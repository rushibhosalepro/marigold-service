import express from "express";
import { prisma } from "./db";
import { api } from "./routes";

export const app = express();

app.use(express.json());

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
