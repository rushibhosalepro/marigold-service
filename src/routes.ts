import { Router, type Request, type Response, type NextFunction } from "express";

import { membersRouter } from "./members";

export const api = Router();

// Single tenant for now, fixed by config and never taken from the request.
// TODO: derive the tenant from an API key once auth is added.
const TENANT_ID = process.env.TENANT_ID ?? "marigold";
api.use((_req: Request, res: Response, next: NextFunction) => {
  res.locals.tenantId = TENANT_ID;
  next();
});

const notImplemented = (_req: Request, res: Response) => res.status(501).json({ error: "not implemented" });

// Search/filter: ?careManager=&riskLevel=&page=&limit=
api.use("/members", membersRouter);

// Prioritised worklist for one care manager.
api.get("/care-managers/:name/worklist", notImplemented);

// Save an outreach outcome. Body: { memberKey, outcome, contactedAt, idempotencyKey }
api.post("/outcomes", notImplemented);

// Trigger an ingest run.
api.post("/ingest", notImplemented);

// Admin/status: ingest runs and record counts.
api.get("/admin/status", notImplemented);
