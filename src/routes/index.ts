import { Router, type NextFunction, type Request, type Response } from "express";
import { config } from "../config";
import { ingestRouter } from "./ingest.routes";
import { membersRouter } from "./members.routes";
import { outcomesRouter } from "./outcomes.routes";
import { worklistRouter } from "./worklist.routes";

export const api = Router();

// TODO: derive the tenant from an API key once auth is added.
api.use((_req: Request, res: Response, next: NextFunction) => {
  res.locals.tenantId = config.tenantId;
  next();
});

api.use("/members", membersRouter);
api.use("/worklist", worklistRouter);
api.use("/outcomes", outcomesRouter);
api.use("/ingest", ingestRouter);

// Admin/status: ingest runs and record counts.
api.get("/admin/status", (_req, res) => res.status(501).json({ error: "not implemented" }));
