import { Router } from "express";
import { prisma } from "../db";
import { validationError } from "../schemas/common";
import { outcomeBodySchema } from "../schemas/outcomes.schemas";

export const outcomesRouter = Router();

type Body = ReturnType<typeof outcomeBodySchema.parse>;

const present = (o: { id: string; memberKey: string; outcome: string; contactedAt: Date }) => ({
  id: o.id,
  memberKey: o.memberKey,
  outcome: o.outcome,
  contactedAt: o.contactedAt,
});

function sameRequest(
  existing: { memberKey: string; outcome: string; contactedAt: Date; recordedBy: string | null },
  body: Body,
) {
  return (
    existing.memberKey === body.memberKey &&
    existing.outcome === body.outcome &&
    existing.contactedAt.getTime() === body.contactedAt.getTime() &&
    existing.recordedBy === (body.recordedBy ?? null)
  );
}

// POST /outcomes
outcomesRouter.post("/", async (req, res, next) => {
  try {
    const parsed = outcomeBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json(validationError(parsed.error));
    const body = parsed.data;
    const tenantId: string = res.locals.tenantId;

    // Replays are answered before any consent check, so a retry returns the original result.
    const replay = async () => {
      const existing = await prisma.outcome.findUnique({
        where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: body.idempotencyKey } },
      });
      if (!existing) return false;
      if (!sameRequest(existing, body)) {
        res.status(409).json({ error: "idempotencyKey was already used with different request data" });
      } else {
        res.status(200).json({ message: "Outcome already recorded", data: present(existing) });
      }
      return true;
    };
    if (await replay()) return;

    const member = await prisma.member.findUnique({
      where: { tenantId_memberKey: { tenantId, memberKey: body.memberKey } },
    });
    if (!member) return res.status(404).json({ error: "member not found" });
    if (member.consent !== "granted" || member.enrollmentStatus !== "active") {
      return res.status(403).json({ error: "member cannot be contacted: consent is not granted or enrollment is not active" });
    }

    try {
      const created = await prisma.$transaction(async (tx) => {
        const outcome = await tx.outcome.create({
          data: {
            tenantId,
            memberKey: member.memberKey,
            outcome: body.outcome,
            contactedAt: body.contactedAt,
            idempotencyKey: body.idempotencyKey,
            recordedBy: body.recordedBy ?? null,
          },
        });
        // Conditional update keeps lastContactAt monotonic even with concurrent writes.
        await tx.member.updateMany({
          where: {
            tenantId,
            memberKey: member.memberKey,
            OR: [{ lastContactAt: null }, { lastContactAt: { lt: body.contactedAt } }],
          },
          data: { lastContactAt: body.contactedAt, lastContactOutcome: body.outcome },
        });
        return outcome;
      });
      return res.status(201).json({ message: "Outcome recorded successfully", data: present(created) });
    } catch (e: any) {
      // Two identical requests raced: the loser finds the winner's row.
      if (e?.code === "P2002" && (await replay())) return;
      throw e;
    }
  } catch (e) {
    next(e);
  }
});
