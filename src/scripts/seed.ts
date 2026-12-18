import { config } from "../config";
import { prisma } from "../db";
import { logger } from "../logger";
import { ingestDirectory } from "../services/ingest.service";

try {
  const result = await ingestDirectory(config.tenantId, config.dataDir, config.tenantName);
  logger.info("seed complete", { tenantId: config.tenantId, ...result });
} finally {
  await prisma.$disconnect();
}
