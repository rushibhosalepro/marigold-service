import { z } from "zod";

export const MAX_LIMIT = 100;

const positiveInt = z
  .string()
  .regex(/^\d+$/, "must be an integer")
  .transform(Number);

export const paginationSchema = {
  page: positiveInt.pipe(z.number().int().min(1)).default(1),
  limit: positiveInt.pipe(z.number().int().min(1).max(MAX_LIMIT)).default(20),
};

const careManager = z.string().trim().min(1, "must not be empty");

export const riskLevelSchema = z
  .enum(["Low", "Moderate", "High", "Very High", "Very_High"])
  .transform((v) => (v === "Very High" ? "Very_High" : v));

export const membersQuerySchema = z.object({
  careManager: careManager.optional(),
  riskLevel: riskLevelSchema.optional(),
  consent: z.enum(["granted", "revoked", "unknown"]).optional(),
  enrollmentStatus: z.enum(["active", "pending", "deceased"]).optional(),
  ...paginationSchema,
});

export const worklistQuerySchema = z.object({
  careManager,
  ...paginationSchema,
});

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

export const memberKeyParamSchema = z.object({ memberKey: z.string().trim().min(1).max(64) });

export function validationError(error: z.ZodError) {
  return {
    error: "invalid request",
    details: error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
  };
}
