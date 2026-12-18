import { Router } from "express";
import { prisma } from "../db";
import type { Prisma } from "../generated/prisma/client";
import { validationError } from "../schemas/common";
import { memberKeyParamSchema, membersQuerySchema } from "../schemas/members.schemas";

export const membersRouter = Router();

const displayRisk = <T extends string | null>(r: T) => (r === "Very_High" ? "Very High" : r);

// GET /members/:memberKey
membersRouter.get("/:memberKey", async (req, res, next) => {
  try {
    const params = memberKeyParamSchema.safeParse(req.params);
    if (!params.success) return res.status(400).json(validationError(params.error));

    const member = await prisma.member.findUnique({
      where: { tenantId_memberKey: { tenantId: res.locals.tenantId, memberKey: params.data.memberKey } },
      include: {
        claims: {
          orderBy: { serviceDate: "desc" },
          select: { code: true, serviceDate: true, receivedDate: true, note: true },
        },
        outcomes: {
          orderBy: { contactedAt: "desc" },
          take: 10,
          select: { outcome: true, contactedAt: true, recordedBy: true },
        },
      },
    });
    if (!member) return res.status(404).json({ error: "member not found" });

    const { tenantId: _tenantId, riskLevel, ...rest } = member;
    res.json({ data: { ...rest, riskLevel: displayRisk(riskLevel) } });
  } catch (e) {
    next(e);
  }
});

// GET /members?careManager=&riskLevel=&consent=&enrollmentStatus=&page=&limit=
membersRouter.get("/", async (req, res, next) => {
  try {
    const parsed = membersQuerySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json(validationError(parsed.error));
    const { page, limit, careManager, riskLevel, consent, enrollmentStatus } = parsed.data;

    const where: Prisma.MemberWhereInput = {
      tenantId: res.locals.tenantId,
      ...(careManager && { careManager }),
      ...(riskLevel && { riskLevel }),
      ...(consent && { consent }),
      ...(enrollmentStatus && { enrollmentStatus }),
    };

    const [total, rows] = await prisma.$transaction([
      prisma.member.count({ where }),
      prisma.member.findMany({
        where,
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { memberKey: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          memberKey: true,
          firstName: true,
          lastName: true,
          careManager: true,
          riskLevel: true,
          consent: true,
          enrollmentStatus: true,
          openGaps: true,
          lastContactAt: true,
        },
      }),
    ]);

    res.json({
      data: rows.map((m) => ({ ...m, riskLevel: displayRisk(m.riskLevel) })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (e) {
    next(e);
  }
});
