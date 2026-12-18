import { config } from "../config";
import { prisma } from "../db";
import { ingestDirectory } from "../services/ingest.service";

try {
  const result = await ingestDirectory(config.tenantId, config.dataDir, config.tenantName);
  console.log(JSON.stringify({ msg: "seed complete", tenantId: config.tenantId, ...result }));
} finally {
  await prisma.$disconnect();
}
