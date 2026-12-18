import path from "node:path";
import { ingestDirectory } from "./ingest";
import { prisma } from "./db";

const tenantId = process.env.TENANT_ID ?? "marigold";
const dir = process.env.DATA_DIR ?? path.join(import.meta.dir, "..", "data");

try {
  const result = await ingestDirectory(tenantId, dir, "Marigold Valley Health Partners");
  console.log(JSON.stringify({ msg: "seed complete", tenantId, ...result }));
} finally {
  await prisma.$disconnect();
}
