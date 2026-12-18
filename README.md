# marigold-service

Backend service that ingests member and claims exports, merges them into one golden record per member, and serves lookup, search, a prioritised care-manager worklist and outreach outcomes.

Stack: Bun, Express 5, Prisma 7, PostgreSQL, Zod.

Deployed base URL: https://marigold-service-production.up.railway.app/ (Railway, with Railway Postgres)

## Run locally

Requirements: [Bun](https://bun.com) and a PostgreSQL database.

```bash
bun install
cp .env.example .env        # set DATABASE_URL (and PORT if you want)
bun run generate            # builds the Prisma client (src/generated is not committed)
bun run migrate:deploy      # creates the tables
bun run seed                # loads data/*.json (same as POST /v1/ingest)
bun run dev                 # http://localhost:3000
bun test                    # unit tests, plus integration tests that use DATABASE_URL under throwaway tenants
```

Environment variables:

| Name | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | none, required | PostgreSQL connection string |
| `PORT` | `3000` | HTTP port |
| `TENANT_ID` | `marigold` | The single tenant this instance serves |
| `DATA_DIR` | `./data` | Folder holding `members_page_N.json` and `recent_claims.json` |

On Windows PowerShell use `curl.exe`, not `curl`.

## Routes

All `/v1` routes use the tenant from `TENANT_ID`. There is no auth yet.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness. Does not touch the database. |
| GET | `/ready` | Readiness. Runs `SELECT 1`, returns 503 if the database is down. |
| GET | `/v1/members` | List and filter. Query: `careManager`, `riskLevel`, `consent`, `enrollmentStatus`, `page`, `limit` (max 100). |
| GET | `/v1/members/:memberKey` | One golden record with claims and recent outcomes. 404 if unknown. |
| GET | `/v1/worklist` | Prioritised worklist. Query: `careManager` (required), `page`, `limit`. |
| POST | `/v1/outcomes` | Save an outreach outcome. Idempotent on `idempotencyKey`. |
| POST | `/v1/ingest` | Merge the files in `DATA_DIR`. Safe to repeat. 409 if a run is in progress. |
| GET | `/v1/admin/status` | Record counts and the last 10 ingest runs. |

Invalid input returns 400 with `{ "error": "invalid request", "details": [{ "field", "message" }] }`.

### Examples

```bash
curl "http://localhost:3000/health"

# Search by care manager and risk
curl "http://localhost:3000/v1/members?careManager=Chandra%20P.&riskLevel=High&page=1&limit=20"

# One member
curl "http://localhost:3000/v1/members/SYN-M-197810"

# Worklist
curl "http://localhost:3000/v1/worklist?careManager=Chandra%20P.&page=1&limit=20"

# Ingest (run it as often as you like, counts do not change)
curl -X POST "http://localhost:3000/v1/ingest"

# Save an outcome
curl -X POST "http://localhost:3000/v1/outcomes" \
  -H "Content-Type: application/json" \
  -d '{"memberKey":"SYN-M-346966","outcome":"reached","contactedAt":"2026-12-18T08:30:00Z","idempotencyKey":"attempt-12345","recordedBy":"user-123"}'

# Status
curl "http://localhost:3000/v1/admin/status"
```

Worklist response:

```json
{
  "data": [
    {
      "memberKey": "SYN-M-346966",
      "careManager": "Chandra P.",
      "riskLevel": "Very_High",
      "openGaps": ["COL-E", "CBP", "EED"],
      "lastContactAt": "2026-11-10T15:49:00.000Z",
      "priorityReason": "Very high risk with 3 open care gaps"
    }
  ],
  "pagination": { "page": 1, "limit": 20, "total": 14, "totalPages": 1 }
}
```

`POST /v1/outcomes` returns 201 on create, 200 with the original outcome on a repeat of the same request, 400 for a bad body, 403 if the member is not `granted` and `active`, 404 for an unknown member, and 409 if the `idempotencyKey` was used with different data.

## Ingest example

`POST /v1/ingest` reads `members_page_1..3.json` (112 members) and `recent_claims.json` (8 claims) from `DATA_DIR`, merges them and returns the run summary. These are the real results of running it three times against an empty tenant:

| Run | `membersNew` | `membersUpdated` | `membersUnchanged` | `claimsNew` | Members in db | Claims in db |
|---|---|---|---|---|---|---|
| 1 | 112 | 0 | 0 | 8 | 112 | 8 |
| 2 | 0 | 0 | 112 | 0 | 112 | 8 |
| 3 | 0 | 0 | 112 | 0 | 112 | 8 |

Response of a repeat run:

```json
{
  "data": {
    "runId": "ee2f3797-295f-4b43-a720-124c845bcbc0",
    "membersRead": 112,
    "claimsRead": 8,
    "rejected": 0,
    "membersNew": 0,
    "membersUpdated": 0,
    "membersUnchanged": 112,
    "claimsNew": 0
  }
}
```

Each run adds an `IngestRun` row (see `/v1/admin/status`), but the member and claim rows stay the same, including `updatedAt`.

Merge example, member `SYN-M-197810`:

| Source | Content |
|---|---|
| `members_page_*.json` | `open_gaps: ["EED", "COL-E", "CBP"]`, last contact `2026-11-04T16:10:00Z` (voicemail) |
| `recent_claims.json` | `EED`, service date 2026-12-12, note `closes_gap` |
| Golden record | `sourceGaps: ["EED", "COL-E", "CBP"]`, `openGaps: ["COL-E", "CBP"]`, `lastContactAt: 2026-11-04T16:10:00Z` |

Ingesting again leaves `EED` closed. If the member gets an outcome saved through `POST /v1/outcomes`, a later ingest of the same files keeps it, because `lastContactAt` is the newest of the export value, the stored value and the saved outcome.

## How the merge works

- A member is identified by `(tenantId, memberKey)`. A claim is identified by `(tenantId, memberKey, code, serviceDate)`. Ingest upserts on those keys.
- The newest snapshot supplies name, care manager, risk, consent and enrollment. An older snapshot never overwrites a newer one, and a revocation applies on the next ingest.
- `sourceGaps` keeps the exported gaps. `openGaps` is recomputed every run as `sourceGaps` minus gaps closed by any stored `closes_gap` claim.
- `lastContactAt` is the newest of the export value, the stored value and any outcome saved through the API. Re-ingesting never moves it back.
- Unchanged members are not written, so a repeat run reports `membersUnchanged` and `updatedAt` does not move.
- One ingest per tenant at a time: a running-run check plus a Postgres advisory lock.

Worklist rules: `consent = granted`, `enrollmentStatus = active`, at least one open gap, matching care manager. Order: risk (Very High, High, Moderate, Low; missing last), then more open gaps, then never-contacted, then oldest contact, then `memberKey`.

## Logging and errors

Logs are one JSON object per line (`time`, `level`, `msg` plus fields). The request log records the method, the route pattern (for example `/v1/members/:memberKey`), the status, the duration and a request ID, which is also returned in the `x-request-id` header. Real paths and query strings are never logged, so member keys, names and care manager names do not reach the logs. Ingest logs only counts and reject reasons.

Unhandled errors return `{ "error": "internal server error" }` with status 500. Only the error class and code are logged, because database error messages can contain row values. Unknown routes return 404 and a malformed JSON body returns 400.

## Assumptions

- One tenant (`marigold`) per running instance. `tenantId` is part of every key, so more tenants can share the tables, but the tenant is fixed by config for now and never read from the request.
- `memberKey` is stable inside this feed. It is not treated as a person identifier across other source systems.
- Source files come from the server folder `DATA_DIR`. Pages are found by file name (`members_page_N.json`), so the page count is not hard-coded.
- Any claim with note `closes_gap` closes its gap, whatever its dates. `informational` claims close nothing.
- A contact time after the snapshot day is a data error. It is ignored, so the member ranks as never contacted and appears on the worklist.
- Outcomes with a `contactedAt` more than 5 minutes in the future are rejected.
- Outcomes are only accepted for members who are `granted` and `active`.

## Data issues and how they were handled

| Issue found in the files | Handling |
|---|---|
| `last_contact_at` mixes `Z` and `-05:00` offsets | Converted to UTC. |
| 2 contact times fall after the snapshot date (2026-12-11) | Treated as invalid and ignored. |
| 9 members with revoked consent, 30 unknown, 3 deceased, 2 pending | Kept in the data, never on the worklist, and outcomes are refused for them. |
| 22 members never contacted (`null` contact) | Ranked ahead of contacted members at the same risk and gap count. |
| 4 claims are `closes_gap`, 4 are `informational`; some are dated after the snapshot | Only `closes_gap` closes a gap. `sourceGaps` is kept so the result can be recomputed. |
| Names with non-ASCII characters (`Engström K.`) | Files are read as UTF-8. Stored and matched exactly. |
| Care manager names are exact strings | Filters match exactly, so `Chandra P.` works and `chandra` does not. |
| No duplicate member keys or orphan claims in the provided files | The code still dedupes (newest snapshot wins) and rejects claims for unknown members. |

Rejected records are counted in `IngestRun.rejected` and logged by reason only, never with member data.

## What I cut

- Auth and per-tenant API keys. The tenant comes from config.
- Ingest by upload or from a queue. Ingest is one synchronous request over local files.
- Dead-letter storage for rejected records (only counted).
- `/metrics`, the audit trail and the consent-aware CSV export (stretch items).
- An HTML admin page. `/v1/admin/status` returns JSON.
- Claim identity uses member, code and service date, so two genuinely different claims that match on all three would merge into one. A source claim ID would fix that.

## Architecture note: scaling to 5M records per tenant

Today ingest is one synchronous request that loads the tenant's members into memory and writes in one transaction. That is fine for about 100 rows and not for 5M.

**Queue.** `POST /ingest` stores the files in object storage, creates an `IngestRun`, and returns 202. A splitter puts chunks of about 1,000 records on a queue (SQS, or pg-boss to avoid a new service). Workers consume chunks.

**Backpressure.** The queue is bounded. Worker concurrency and the database pool are capped, and each tenant has its own concurrency limit so one large load cannot starve the others. When the queue is full, `/ingest` returns 429 with `Retry-After`. Workers slow down when database latency rises.

**Retries and idempotent consumers.** Delivery is at-least-once. A failed chunk retries with exponential backoff and jitter, then moves to a dead-letter queue with a reason and no member data. Replays are harmless because members upsert on `(tenantId, memberKey)`, claims upsert on their natural key, unchanged rows are skipped, and an older snapshot cannot overwrite a newer one. Chunk completion is recorded by `(runId, chunkNo)`.

**Reads and writes.** The worklist sort moves into SQL with a partial index on `(tenantId, careManager, riskLevel)` for granted, active members with gaps. Bulk loads go through a staging table with `COPY`, then a merge. Tables are partitioned by tenant hash.

**What Postgres gives up.** Writes scale only on one primary, and sharding is manual. Ingest throughput is capped by that primary. Gap arrays make cross-member analytics slower than a column store, so analytics should run on a replica or warehouse. This holds at 5M rows per tenant and gets harder with hundreds of tenants on one instance.

## AI-usage note

I used Kiro, an AI coding agent in the IDE, as a pair programmer. We discussed the stack together, and I decided how to store the data. I designed the schema from the exported files, with Kiro guiding me. I chose which routes to build and wrote the contracts and business rules (worklist, outcomes, idempotent ingest). Kiro drafted code from those, and I reviewed it and pushed back to improve it. I raised the security concerns myself and gave the suggestions for fixing them.

One output I rejected: Kiro read the tenant from an `x-tenant-id` header. I saw that any caller could read any tenant's data, so I had it removed and fixed the tenant in server config. I ran the migrations, seed and ingest against my own database and checked the results.