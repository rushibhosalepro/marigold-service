import path from "node:path";
import { Router } from "express";
import { ingestDirectory, IngestBusyError } from "./ingest";

export const ingestRouter = Router();

const DATA_DIR = process.env.DATA_DIR ?? path.join(import.meta.dir, "..", "data");

// POST /ingest: merges the export files in DATA_DIR. Safe to run repeatedly.
ingestRouter.post("/", async (_req, res, next) => {
  try {
    const result = await ingestDirectory(res.locals.tenantId, DATA_DIR);
    res.status(200).json({ data: result });
  } catch (e) {
    if (e instanceof IngestBusyError) return res.status(409).json({ error: e.message });
    next(e);
  }
});
