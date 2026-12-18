import path from "node:path";

export const config = {
  port: Number(process.env.PORT ?? 3000),
  // Single tenant for now, fixed by config and never taken from the request.
  tenantId: process.env.TENANT_ID ?? "marigold",
  tenantName: "Marigold Valley Health Partners",
  dataDir: process.env.DATA_DIR ?? path.resolve(import.meta.dir, "..", "data"),
};
