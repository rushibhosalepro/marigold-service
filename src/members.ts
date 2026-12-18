import { Router } from "express";
import { prisma } from "./db";
import type { Prisma } from "./generated/prisma/client";

export const membersRouter = Router();

const RISK_IN: Record<string, "Low" | "Moderate" | "High" | "Very_High"> = {
  Low: "Low",
  Moderate: "Moderate",
  High: "High",
  "Very High": "Very_High",
  Very_High: "Very_High",
};
const CONSENT = ["granted", "revoked", "unknown"] as const;
const ENROLLMENT = ["active", "pending", "deceased"] as const;

const MAX_LIMIT = 100;

function intParam(value: unknown, fallback: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  return Number(value);
}

// GET /members/:memberKey
membersRouter.get("/:memberKey", async (req, res, next) => {
  try {
    const member = await prisma.member.findUnique({
      where: { tenantId_memberKey: { tenantId: res.locals.tenantId, memberKey: req.params.memberKey } },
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
    res.json({ data: { ...rest, riskLevel: riskLevel === "Very_High" ? "Very High" : riskLevel } });
  } catch (e) {
    next(e);
  }
});

// GET /members?careManager=&riskLevel=&consent=&enrollmentStatus=&page=&limit=
membersRouter.get("/", async (req, res, next) => {
  try {
    const q = req.query;
    const page = intParam(q.page, 1);
    const limit = intParam(q.limit, 20);
    if (page === null || page < 1) return res.status(400).json({ error: "page must be an integer >= 1" });
    if (limit === null || limit < 1 || limit > MAX_LIMIT)
      return res.status(400).json({ error: `limit must be an integer between 1 and ${MAX_LIMIT}` });

    const where: Prisma.MemberWhereInput = { tenantId: res.locals.tenantId };

    if (q.careManager !== undefined) {
      if (typeof q.careManager !== "string" || !q.careManager.trim())
        return res.status(400).json({ error: "careManager must be a non-empty string" });
      where.careManager = q.careManager.trim();
    }
    if (q.riskLevel !== undefined) {
      const risk = typeof q.riskLevel === "string" ? RISK_IN[q.riskLevel] : undefined;
      if (!risk) return res.status(400).json({ error: "riskLevel must be Low, Moderate, High or Very High" });
      where.riskLevel = risk;
    }
    if (q.consent !== undefined) {
      if (!CONSENT.includes(q.consent as any)) return res.status(400).json({ error: "invalid consent" });
      where.consent = q.consent as (typeof CONSENT)[number];
    }
    if (q.enrollmentStatus !== undefined) {
      if (!ENROLLMENT.includes(q.enrollmentStatus as any))
        return res.status(400).json({ error: "invalid enrollmentStatus" });
      where.enrollmentStatus = q.enrollmentStatus as (typeof ENROLLMENT)[number];
    }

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
      data: rows.map((m) => ({
        ...m,
        riskLevel: m.riskLevel === "Very_High" ? "Very High" : m.riskLevel,
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (e) {
    next(e);
  }
});
