import { z } from "zod";

const CLOCK_SKEW_MS = 5 * 60 * 1000;

export const outcomeBodySchema = z
  .object({
    memberKey: z.string().trim().min(1).max(64),
    outcome: z.enum(["reached", "voicemail", "no_answer", "wrong_number"]),
    contactedAt: z.iso
      .datetime({ offset: true })
      .transform((s) => new Date(s))
      .refine((d) => d.getTime() <= Date.now() + CLOCK_SKEW_MS, "must not be in the future"),
    idempotencyKey: z.string().trim().min(1).max(128),
    recordedBy: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
