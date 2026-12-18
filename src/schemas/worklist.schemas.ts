import { z } from "zod";
import { careManagerSchema, paginationSchema } from "./common";

export const worklistQuerySchema = z.object({
  careManager: careManagerSchema,
  ...paginationSchema,
});
