import { Router } from "express";
import { config } from "../config";
import { IngestBusyError, ingestDirectory } from "../services/ingest.service";

export const ingestRouter = Router();

// POST /ingest: merges the export files in DATA_DIR. Safe to run repeatedly.
ingestRouter.post("/", async (_req, res, next) => {
  try {
    const result = await ingestDirectory(res.locals.tenantId, config.dataDir);
    res.status(200).json({ data: result });
  } catch (e) {
    if (e instanceof IngestBusyError) return res.status(409).json({ error: e.message });
    next(e);
  }
});
