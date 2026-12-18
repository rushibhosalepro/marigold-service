import { Router } from "express";
import { prisma } from "../db";

export const adminRouter = Router();

const RECENT_RUNS = 10;

// GET /admin/status: record counts and recent ingest runs. Counts only, no member data.
adminRouter.get("/status", async (_req, res, next) => {
  try {
    const tenantId: string = res.locals.tenantId;
    const [members, claims, outcomes, ingestRuns, runs, byConsent, byEnrollment] = await Promise.all([
      prisma.member.count({ where: { tenantId } }),
      prisma.claim.count({ where: { tenantId } }),
      prisma.outcome.count({ where: { tenantId } }),
      prisma.ingestRun.count({ where: { tenantId } }),
      prisma.ingestRun.findMany({
        where: { tenantId },
        orderBy: { startedAt: "desc" },
        take: RECENT_RUNS,
        select: {
          id: true,
          status: true,
          startedAt: true,
          finishedAt: true,
          membersRead: true,
          membersNew: true,
          membersUpdated: true,
          membersUnchanged: true,
          claimsRead: true,
          claimsNew: true,
          rejected: true,
          error: true,
        },
      }),
      prisma.member.groupBy({ by: ["consent"], where: { tenantId }, _count: { _all: true } }),
      prisma.member.groupBy({ by: ["enrollmentStatus"], where: { tenantId }, _count: { _all: true } }),
    ]);

    res.json({
      data: {
        tenantId,
        counts: { members, claims, outcomes, ingestRuns },
        membersByConsent: Object.fromEntries(byConsent.map((r) => [r.consent, r._count._all])),
        membersByEnrollment: Object.fromEntries(byEnrollment.map((r) => [r.enrollmentStatus, r._count._all])),
        recentIngestRuns: runs,
      },
    });
  } catch (e) {
    next(e);
  }
});
