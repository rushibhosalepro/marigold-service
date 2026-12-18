import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// These tests use the database from DATABASE_URL, but only under throwaway tenants that are deleted afterwards.
const TENANT = `itest-${crypto.randomUUID().slice(0, 8)}`;
const OTHER = `itest-${crypto.randomUUID().slice(0, 8)}`;
process.env.TENANT_ID = TENANT; // must be set before the app is imported

const { prisma } = await import("./db");
const { app } = await import("./app");
const { ingestDirectory } = await import("./services/ingest.service");

let dir: string;
let server: ReturnType<typeof app.listen>;
let base: string;

const page = {
  snapshot_date: "2026-12-11",
  data: [
    {
      member_key: "T-A",
      first_name: "Ann",
      last_name: "Able",
      care_manager: "Test CM",
      risk_level: "High",
      open_gaps: ["EED", "CBP"],
      last_contact_at: null,
      last_contact_outcome: null,
      outreach_consent: "granted",
      enrollment_status: "active",
    },
    {
      member_key: "T-REVOKED",
      first_name: "Bob",
      last_name: "Baker",
      care_manager: "Test CM",
      risk_level: "Low",
      open_gaps: ["CBP"],
      outreach_consent: "revoked",
      enrollment_status: "active",
    },
    {
      member_key: "T-PENDING",
      first_name: "Cy",
      last_name: "Cole",
      care_manager: "Test CM",
      risk_level: "Low",
      open_gaps: ["CBP"],
      outreach_consent: "granted",
      enrollment_status: "pending",
    },
  ],
};
const claims = {
  data: [{ member_key: "T-A", code: "EED", service_date: "2026-12-12", received_date: "2026-12-15", note: "closes_gap" }],
};

const post = (route: string, body?: unknown) =>
  fetch(`${base}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const outcome = (over: Record<string, unknown> = {}) => ({
  memberKey: "T-A",
  outcome: "reached",
  contactedAt: "2026-12-15T10:00:00Z",
  idempotencyKey: "k-1",
  ...over,
});

async function cleanup(tenantId: string) {
  await prisma.outcome.deleteMany({ where: { tenantId } });
  await prisma.claim.deleteMany({ where: { tenantId } });
  await prisma.member.deleteMany({ where: { tenantId } });
  await prisma.ingestRun.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "marigold-"));
  await writeFile(path.join(dir, "members_page_1.json"), JSON.stringify(page));
  await writeFile(path.join(dir, "recent_claims.json"), JSON.stringify(claims));
  server = app.listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
}, 30_000);

afterAll(async () => {
  server?.close();
  await cleanup(TENANT);
  await cleanup(OTHER);
  await prisma.$disconnect();
  if (dir) await rm(dir, { recursive: true, force: true });
}, 30_000);

describe("ingest idempotency", () => {
  test("first run inserts, repeats change nothing", async () => {
    const first = await ingestDirectory(TENANT, dir);
    expect(first).toMatchObject({ membersNew: 3, claimsNew: 1, membersUnchanged: 0, rejected: 0 });

    for (let i = 0; i < 2; i++) {
      const again = await ingestDirectory(TENANT, dir);
      expect(again).toMatchObject({ membersNew: 0, membersUpdated: 0, membersUnchanged: 3, claimsNew: 0 });
    }
    expect(await prisma.member.count({ where: { tenantId: TENANT } })).toBe(3);
    expect(await prisma.claim.count({ where: { tenantId: TENANT } })).toBe(1);
    expect(await prisma.ingestRun.count({ where: { tenantId: TENANT } })).toBe(3);
  }, 60_000);

  test("a closing claim removes the gap and it stays closed", async () => {
    const m = await prisma.member.findUnique({ where: { tenantId_memberKey: { tenantId: TENANT, memberKey: "T-A" } } });
    expect(m?.sourceGaps).toEqual(["EED", "CBP"]);
    expect(m?.openGaps).toEqual(["CBP"]);
  });

  test("the same member key in another tenant is a separate record", async () => {
    await ingestDirectory(OTHER, dir);
    expect(await prisma.member.count({ where: { memberKey: "T-A", tenantId: { in: [TENANT, OTHER] } } })).toBe(2);
    expect(await prisma.member.count({ where: { tenantId: TENANT } })).toBe(3);
  }, 30_000);
});

describe("POST /v1/outcomes", () => {
  test("creates an outcome and updates the member's last contact", async () => {
    const res = await post("/v1/outcomes", outcome());
    expect(res.status).toBe(201);
    const m = await prisma.member.findUnique({ where: { tenantId_memberKey: { tenantId: TENANT, memberKey: "T-A" } } });
    expect(m?.lastContactAt?.toISOString()).toBe("2026-12-15T10:00:00.000Z");
    expect(m?.lastContactOutcome).toBe("reached");
  }, 30_000);

  test("the same request again returns the original outcome without a duplicate", async () => {
    const first = (await (await post("/v1/outcomes", outcome())).json()) as any;
    const res = await post("/v1/outcomes", outcome());
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data.id).toBe(first.data.id);
    expect(await prisma.outcome.count({ where: { tenantId: TENANT, idempotencyKey: "k-1" } })).toBe(1);
  }, 30_000);

  test("same key with different data returns 409", async () => {
    const res = await post("/v1/outcomes", outcome({ outcome: "voicemail" }));
    expect(res.status).toBe(409);
  }, 30_000);

  test("an older outcome does not move last contact backwards", async () => {
    const res = await post("/v1/outcomes", outcome({ idempotencyKey: "k-2", contactedAt: "2026-12-01T10:00:00Z", outcome: "no_answer" }));
    expect(res.status).toBe(201);
    const m = await prisma.member.findUnique({ where: { tenantId_memberKey: { tenantId: TENANT, memberKey: "T-A" } } });
    expect(m?.lastContactAt?.toISOString()).toBe("2026-12-15T10:00:00.000Z");
    expect(m?.lastContactOutcome).toBe("reached");
  }, 30_000);

  test("a saved outcome survives a re-ingest", async () => {
    await ingestDirectory(TENANT, dir);
    const m = await prisma.member.findUnique({ where: { tenantId_memberKey: { tenantId: TENANT, memberKey: "T-A" } } });
    expect(m?.lastContactAt?.toISOString()).toBe("2026-12-15T10:00:00.000Z");
    expect(await prisma.outcome.count({ where: { tenantId: TENANT } })).toBe(2);
  }, 30_000);

  test("revoked consent and non-active enrollment return 403", async () => {
    expect((await post("/v1/outcomes", outcome({ memberKey: "T-REVOKED", idempotencyKey: "k-3" }))).status).toBe(403);
    expect((await post("/v1/outcomes", outcome({ memberKey: "T-PENDING", idempotencyKey: "k-4" }))).status).toBe(403);
  }, 30_000);

  test("unknown member returns 404", async () => {
    expect((await post("/v1/outcomes", outcome({ memberKey: "T-NOPE", idempotencyKey: "k-5" }))).status).toBe(404);
  }, 30_000);

  test("bad body returns 400", async () => {
    expect((await post("/v1/outcomes", outcome({ outcome: "nope", idempotencyKey: "k-6" }))).status).toBe(400);
    expect((await post("/v1/outcomes", outcome({ contactedAt: "2099-01-01T00:00:00Z", idempotencyKey: "k-7" }))).status).toBe(400);
    const bad = await fetch(`${base}/v1/outcomes`, { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" });
    expect(bad.status).toBe(400);
  }, 30_000);
});

describe("GET /metrics", () => {
  test("exposes counters using route patterns only", async () => {
    await fetch(`${base}/v1/members/T-A`);
    const res = await fetch(`${base}/metrics`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("# TYPE http_requests_total counter");
    expect(text).toContain('route="/v1/members/:memberKey"');
    expect(text).toContain('ingest_runs_total{status="succeeded"}');
    expect(text).not.toContain("T-A");
  }, 30_000);
});

describe("GET /v1/worklist", () => {
  test("lists only granted, active members with open gaps", async () => {
    const res = await fetch(`${base}/v1/worklist?careManager=Test%20CM`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.data.map((m: { memberKey: string }) => m.memberKey)).toEqual(["T-A"]);
    expect(body.pagination.total).toBe(1);
  }, 30_000);

  test("requires careManager", async () => {
    expect((await fetch(`${base}/v1/worklist`)).status).toBe(400);
  });
});
