import { Router } from "express";
import { prisma } from "../db";
import { validationError } from "../schemas/common";
import { prioritizeMembers, prioritizeTodays20, priorityReason, todays20Reason } from "../services/priority";
import { todays20QuerySchema, worklistQuerySchema } from "../schemas/worklist.schemas";

export const worklistRouter = Router();

// GET /worklist?careManager=&page=&limit=
// Unchanged. Care managers see the same results as before.
worklistRouter.get("/", async (req, res, next) => {
  try {
    const parsed = worklistQuerySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json(validationError(parsed.error));
    const { careManager, page, limit } = parsed.data;

    const members = await prisma.member.findMany({
      where: {
        tenantId: res.locals.tenantId,
        careManager,
        consent: "granted",
        enrollmentStatus: "active",
        openGaps: { isEmpty: false },
      },
      select: {
        memberKey: true,
        careManager: true,
        riskLevel: true,
        openGaps: true,
        lastContactAt: true,
        snapshotDate: true,
      },
    });

    const snapshot = members[0]?.snapshotDate;
    const asOf = snapshot ? new Date(snapshot.getTime() + 86_400_000 - 1) : new Date();

    const sorted = prioritizeMembers(members, asOf);
    const total = sorted.length;
    const pageRows = sorted.slice((page - 1) * limit, page * limit);

    res.json({
      data: pageRows.map((m) => ({
        memberKey: m.memberKey,
        careManager: m.careManager,
        riskLevel: m.riskLevel,
        openGaps: m.openGaps,
        lastContactAt: m.lastContactAt,
        priorityReason: priorityReason(m, asOf),
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (e) {
    next(e);
  }
});

// GET /worklist/todays-20?careManager=
// Returns the 20 highest-priority members to call today.
// When fewer than 30 days remain in the measure year, gap count outranks risk.
// The existing GET /worklist route is unchanged.
worklistRouter.get("/todays-20", async (req, res, next) => {
  try {
    const parsed = todays20QuerySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json(validationError(parsed.error));
    const { careManager } = parsed.data;

    const [members, latest] = await Promise.all([
      prisma.member.findMany({
        where: {
          tenantId: res.locals.tenantId,
          careManager,
          consent: "granted",
          enrollmentStatus: "active",
          openGaps: { isEmpty: false },
        },
        select: {
          memberKey: true,
          careManager: true,
          riskLevel: true,
          openGaps: true,
          lastContactAt: true,
          snapshotDate: true,
        },
      }),
      prisma.member.findFirst({
        where: { tenantId: res.locals.tenantId },
        orderBy: { snapshotDate: "desc" },
        select: { snapshotDate: true },
      }),
    ]);

    const asOf = latest?.snapshotDate
      ? new Date(latest.snapshotDate.getTime() + 86_400_000 - 1)
      : new Date();

    const top20 = prioritizeTodays20(members, asOf);

    res.json({
      data: top20.map((m) => ({
        memberKey: m.memberKey,
        careManager: m.careManager,
        riskLevel: m.riskLevel,
        openGaps: m.openGaps,
        lastContactAt: m.lastContactAt,
        priorityReason: todays20Reason(m, asOf),
      })),
      total: members.length,
      showing: top20.length,
    });
  } catch (e) {
    next(e);
  }
});
