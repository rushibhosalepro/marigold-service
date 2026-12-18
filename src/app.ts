import express, { type ErrorRequestHandler } from "express";
import { prisma } from "./db";
import { logger } from "./logger";
import { observeRequest, renderMetrics } from "./metrics";
import { api } from "./routes";

export const app = express();

app.use(express.json());

// Request log. It records the route pattern (for example /v1/members/:memberKey),
// never the real path or query string, so no member identifiers reach the logs.
app.use((req, res, next) => {
  const start = performance.now();
  const requestId = crypto.randomUUID();
  res.setHeader("x-request-id", requestId);
  res.on("finish", () => {
    const route = req.route ? `${req.baseUrl}${req.route.path}` : "unmatched";
    const ms = performance.now() - start;
    observeRequest(req.method, route, res.statusCode, ms / 1000);
    logger.info("request", {
      requestId,
      method: req.method,
      route,
      status: res.statusCode,
      durationMs: Math.round(ms),
    });
  });
  next();
});

// Prometheus metrics.
app.get("/metrics", (_req, res) => {
  res.type("text/plain; version=0.0.4").send(renderMetrics());
});

// Liveness: the process is up. Does not touch the database.
app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

// Readiness: the database answers.
app.get("/ready", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ready" });
  } catch {
    res.status(503).json({ status: "unavailable" });
  }
});

app.use("/v1", api);

app.use((_req, res) => {
  res.status(404).json({ error: "not found" });
});

const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "invalid JSON body" });
  // Log the error class and code only. Messages from the database can contain row values.
  logger.error("unhandled error", {
    errorName: err?.name ?? "Error",
    errorCode: err?.code,
    method: req.method,
    route: req.route ? `${req.baseUrl}${req.route.path}` : "unmatched",
  });
  res.status(500).json({ error: "internal server error" });
};
app.use(errorHandler);
