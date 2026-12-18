import { z } from "zod";
import { careManagerSchema, paginationSchema } from "./common";

export const riskLevelSchema = z
  .enum(["Low", "Moderate", "High", "Very High", "Very_High"])
  .transform((v) => (v === "Very High" ? "Very_High" : v));

export const membersQuerySchema = z.object({
  careManager: careManagerSchema.optional(),
  riskLevel: riskLevelSchema.optional(),
  consent: z.enum(["granted", "revoked", "unknown"]).optional(),
  enrollmentStatus: z.enum(["active", "pending", "deceased"]).optional(),
  ...paginationSchema,
});

export const memberKeyParamSchema = z.object({ memberKey: z.string().trim().min(1).max(64) });
