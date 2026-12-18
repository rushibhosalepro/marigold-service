import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "../db";
import { logger } from "../logger";
import { observeIngest } from "../metrics";
import {
  CLOSING_NOTE,
  isUnchanged,
  mergeMember,
  parseClaim,
  parseMember,
  type ContactEvent,
  type GoldenMember,
  type RawClaim,
  type RawMember,
  type SourceFields,
} from "./merge";

export class IngestBusyError extends Error {
  constructor() {
    super("an ingest is already running for this tenant");
  }
}

export type IngestResult = {
  runId: string;
  membersRead: number;
  membersNew: number;
  membersUpdated: number;
  membersUnchanged: number;
  claimsRead: number;
  claimsNew: number;
  rejected: number;
};

type Page = { snapshot_date?: string; data?: RawMember[] };

const STALE_RUN_MS = 15 * 60 * 1000;

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, "utf8")) as T;
}

/** Finds members_page_N.json files by name, so the page count does not have to be declared. */
async function readMemberPages(dir: string): Promise<Page[]> {
  const names = (await readdir(dir))
    .map((n) => ({ n, m: /^members_page_(\d+)\.json$/.exec(n) }))
    .filter((x) => x.m)
    .sort((a, b) => Number(a.m![1]) - Number(b.m![1]));
  if (names.length === 0) throw new Error("no members_page_N.json files found");
  return Promise.all(names.map((x) => readJson<Page>(path.join(dir, x.n))));
}

async function readClaims(dir: string): Promise<RawClaim[]> {
  try {
    const body = await readJson<{ data?: RawClaim[] }>(path.join(dir, "recent_claims.json"));
    return Array.isArray(body.data) ? body.data : [];
  } catch (e: any) {
    if (e?.code === "ENOENT") return [];
    throw e;
  }
}

const claimKey = (memberKey: string, code: string, serviceDate: Date) =>
  `${memberKey}|${code}|${serviceDate.toISOString().slice(0, 10)}`;

export async function ingestDirectory(tenantId: string, dir: string, tenantName = tenantId): Promise<IngestResult> {
  await prisma.tenant.upsert({ where: { id: tenantId }, update: {}, create: { id: tenantId, name: tenantName } });

  const running = await prisma.ingestRun.findFirst({
    where: { tenantId, status: "running", startedAt: { gt: new Date(Date.now() - STALE_RUN_MS) } },
  });
  if (running) throw new IngestBusyError();

  const run = await prisma.ingestRun.create({ data: { tenantId } });

  try {
    const pages = await readMemberPages(dir);
    const rawClaims = await readClaims(dir);

    let rejected = 0;
    const rejectReasons: Record<string, number> = {};
    const reject = (reason: string) => {
      rejected++;
      rejectReasons[reason] = (rejectReasons[reason] ?? 0) + 1;
    };

    // Parse members. If a key repeats, the newest snapshot wins; on a tie the later row wins.
    let membersRead = 0;
    const incoming = new Map<string, { source: SourceFields; contact: ContactEvent }>();
    for (const page of pages) {
      const snapshot = new Date(page.snapshot_date ?? "");
      for (const raw of page.data ?? []) {
        membersRead++;
        const p = parseMember(raw, snapshot);
        if (!p.ok) {
          reject(p.reason);
          continue;
        }
        const prev = incoming.get(p.memberKey);
        if (!prev || p.source.snapshotDate.getTime() >= prev.source.snapshotDate.getTime()) {
          incoming.set(p.memberKey, { source: p.source, contact: p.contact });
        }
      }
    }

    const claimsIn = new Map<string, Extract<ReturnType<typeof parseClaim>, { ok: true }>>();
    for (const raw of rawClaims) {
      const c = parseClaim(raw);
      if (!c.ok) {
        reject(c.reason);
        continue;
      }
      const k = claimKey(c.memberKey, c.code, c.serviceDate);
      const prev = claimsIn.get(k);
      if (!prev || c.receivedDate.getTime() >= prev.receivedDate.getTime()) claimsIn.set(k, c);
    }

    const summary = await prisma.$transaction(
      async (tx) => {
        // Only one ingest per tenant can write at a time.
        const lock = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${tenantId})) AS locked`;
        if (!lock[0]?.locked) throw new IngestBusyError();

        const existingRows = await tx.member.findMany({ where: { tenantId } });
        const existing = new Map(existingRows.map((m) => [m.memberKey, m as GoldenMember & { memberKey: string }]));
        const existingClaims = await tx.claim.findMany({ where: { tenantId } });
        const outcomes = await tx.outcome.findMany({
          where: { tenantId },
          orderBy: { contactedAt: "desc" },
          distinct: ["memberKey"],
          select: { memberKey: true, contactedAt: true, outcome: true },
        });
        const latestOutcome = new Map(outcomes.map((o) => [o.memberKey, o]));

        // Claims: stored claims plus incoming ones. Incoming wins on the same key.
        const claimMap = new Map(
          existingClaims.map((c) => [claimKey(c.memberKey, c.code, c.serviceDate), c] as const),
        );
        let claimsNew = 0;
        const claimCreates: { tenantId: string; memberKey: string; code: string; serviceDate: Date; receivedDate: Date; note: string }[] = [];
        const claimUpdates: typeof claimCreates = [];
        const touched = new Set<string>();

        for (const [k, c] of claimsIn) {
          if (!incoming.has(c.memberKey) && !existing.has(c.memberKey)) {
            reject("claim_for_unknown_member");
            continue;
          }
          const row = {
            tenantId,
            memberKey: c.memberKey,
            code: c.code,
            serviceDate: c.serviceDate,
            receivedDate: c.receivedDate,
            note: c.note,
          };
          const prev = claimMap.get(k);
          if (!prev) {
            claimCreates.push(row);
            claimsNew++;
          } else if (prev.receivedDate.getTime() !== c.receivedDate.getTime() || prev.note !== c.note) {
            claimUpdates.push(row);
          } else {
            continue;
          }
          claimMap.set(k, row as any);
          touched.add(c.memberKey);
        }

        const closed = new Map<string, Set<string>>();
        for (const c of claimMap.values()) {
          if (c.note !== CLOSING_NOTE) continue;
          if (!closed.has(c.memberKey)) closed.set(c.memberKey, new Set());
          closed.get(c.memberKey)!.add(c.code);
        }

        // Members to recompute: everyone in the export, plus existing members whose claims changed.
        const targets = new Set<string>([...incoming.keys(), ...[...touched].filter((k) => existing.has(k))]);

        const memberCreates: any[] = [];
        const memberUpdates: { memberKey: string; data: GoldenMember }[] = [];
        let membersUnchanged = 0;

        for (const key of targets) {
          const prev = existing.get(key) ?? null;
          const next = mergeMember({
            incoming: incoming.get(key) ?? null,
            existing: prev,
            closedGaps: closed.get(key) ?? new Set(),
            latestOutcome: latestOutcome.get(key)
              ? { contactedAt: latestOutcome.get(key)!.contactedAt, outcome: latestOutcome.get(key)!.outcome }
              : null,
          });
          if (!next) continue;
          if (!prev) memberCreates.push({ tenantId, memberKey: key, ...next });
          else if (isUnchanged(prev, next)) membersUnchanged++;
          else memberUpdates.push({ memberKey: key, data: next });
        }

        // Members first, because claims reference them.
        if (memberCreates.length) await tx.member.createMany({ data: memberCreates, skipDuplicates: true });
        for (const u of memberUpdates) {
          await tx.member.update({ where: { tenantId_memberKey: { tenantId, memberKey: u.memberKey } }, data: u.data });
        }
        if (claimCreates.length) await tx.claim.createMany({ data: claimCreates, skipDuplicates: true });
        for (const c of claimUpdates) {
          await tx.claim.update({
            where: {
              tenantId_memberKey_code_serviceDate: {
                tenantId,
                memberKey: c.memberKey,
                code: c.code,
                serviceDate: c.serviceDate,
              },
            },
            data: { receivedDate: c.receivedDate, note: c.note },
          });
        }

        return {
          membersNew: memberCreates.length,
          membersUpdated: memberUpdates.length,
          membersUnchanged,
          claimsNew,
        };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );

    const result = { membersRead, claimsRead: rawClaims.length, rejected, ...summary };
    await prisma.ingestRun.update({
      where: { id: run.id },
      data: { status: "succeeded", finishedAt: new Date(), ...result },
    });
    observeIngest("succeeded", result);
    logger.info("ingest finished", { runId: run.id, ...result, rejectReasons });
    return { runId: run.id, ...result };
  } catch (e) {
    observeIngest("failed");
    await prisma.ingestRun.update({
      where: { id: run.id },
      data: { status: "failed", finishedAt: new Date(), error: e instanceof Error ? e.message : "unknown error" },
    });
    throw e;
  }
}
