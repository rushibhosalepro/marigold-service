import { z } from "zod";

export const MAX_LIMIT = 100;

const positiveInt = z.string().regex(/^\d+$/, "must be an integer").transform(Number);

export const paginationSchema = {
  page: positiveInt.pipe(z.number().int().min(1)).default(1),
  limit: positiveInt.pipe(z.number().int().min(1).max(MAX_LIMIT)).default(20),
};

export const careManagerSchema = z.string().trim().min(1, "must not be empty");

export function validationError(error: z.ZodError) {
  return {
    error: "invalid request",
    details: error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
  };
}
