import { Router } from "express";
import { prisma } from "../db";
import { validationError } from "../schemas/common";
import { prioritizeMembers, priorityReason } from "../services/priority";
import { worklistQuerySchema } from "../schemas/worklist.schemas";

export const worklistRouter = Router();

// GET /worklist?careManager=&page=&limit=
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

    // Contact times after the end of the snapshot day cannot be real, so ranking ignores them.
    const snapshot = members[0]?.snapshotDate;
    const asOf = snapshot ? new Date(snapshot.getTime() + 24 * 60 * 60 * 1000 - 1) : new Date();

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
