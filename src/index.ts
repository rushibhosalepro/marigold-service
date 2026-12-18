import express from "express";
import { prisma } from "./db";
import { api } from "./routes";

const app = express();
const port = process.env.PORT || 3000;
app.use(express.json());

// health route
app.get("/health", (req, res) => {
  res.json({
    status: "ok",
  });
});

// database ready route
app.get("/ready", async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ready" });
  } catch {
    res.status(503).json({ status: "unavailable" });
  }
});

app.use("/v1", api);
app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
});
