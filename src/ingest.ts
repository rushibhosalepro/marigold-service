import { readFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db";
import type { Consent, ContactOutcome, EnrollmentStatus, RiskLevel } from "./generated/prisma/client";

type RawMember = {
  member_key?: string;
  first_name?: string;
  last_name?: string;
  sex?: string | null;
  birth_year?: number | null;
  preferred_language?: string | null;
  phone?: string | null;
  care_manager?: string | null;
  risk_level?: string | null;
  open_gaps?: string[] | null;
  last_contact_at?: string | null;
  last_contact_outcome?: string | null;
  outreach_consent?: string | null;
  enrollment_status?: string | null;
};

type RawClaim = {
  member_key?: string;
  code?: string;
  service_date?: string;
  received_date?: string;
  note?: string;
};

const RISK: Record<string, RiskLevel> = {
  Low: "Low",
  Moderate: "Moderate",
  High: "High",
  "Very High": "Very_High",
};
const CONSENT = new Set<Consent>(["granted", "revoked", "unknown"]);
const ENROLLMENT = new Set<EnrollmentStatus>(["active", "pending", "deceased"]);
const OUTCOME = new Set<ContactOutcome>(["reached", "voicemail", "no_answer", "wrong_number"]);

const toDate = (s: string) => new Date(s);
const isValidDate = (d: Date) => !Number.isNaN(d.getTime());

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, "utf8")) as T;
}

export type IngestResult = {
  runId: string;
  membersRead: number;
  membersNew: number;
  membersUpdated: number;
  claimsRead: number;
  rejected: number;
};

export async function ingestDirectory(tenantId: string, dir: string, tenantName = tenantId): Promise<IngestResult> {
  await prisma.tenant.upsert({ where: { id: tenantId }, update: {}, create: { id: tenantId, name: tenantName } });
  const run = await prisma.ingestRun.create({ data: { tenantId } });

  try {
    const members: RawMember[] = [];
    let snapshotDate: string | undefined;
    for (let page = 1; ; page++) {
      const file = path.join(dir, `members_page_${page}.json`);
      let body: { snapshot_date: string; total_pages: number; data: RawMember[] };
      try {
        body = await readJson(file);
      } catch (e: any) {
        if (e?.code === "ENOENT" && page > 1) break;
        throw e;
      }
      snapshotDate = body.snapshot_date;
      members.push(...body.data);
      if (page >= body.total_pages) break;
    }
    const claimsBody = await readJson<{ data: RawClaim[] }>(path.join(dir, "recent_claims.json"));
    const claims = claimsBody.data;

    let rejected = 0;
    const snapshot = toDate(snapshotDate!);

    // Claims that close gaps, keyed by member.
    const validClaims: Required<RawClaim>[] = [];
    for (const c of claims) {
      const key = c.member_key?.trim();
      if (!key || !c.code || !c.service_date || !c.received_date || !c.note) {
        rejected++;
        continue;
      }
      if (!isValidDate(toDate(c.service_date)) || !isValidDate(toDate(c.received_date))) {
        rejected++;
        continue;
      }
      validClaims.push({ ...(c as Required<RawClaim>), member_key: key });
    }
    const closed = new Map<string, Set<string>>();
    for (const c of validClaims) {
      if (c.note !== "closes_gap") continue;
      if (!closed.has(c.member_key)) closed.set(c.member_key, new Set());
      closed.get(c.member_key)!.add(c.code);
    }

    // Outcomes saved through the API must survive a re-ingest.
    const outcomes = await prisma.outcome.findMany({ where: { tenantId }, orderBy: { contactedAt: "desc" } });
    const latestOutcome = new Map<string, (typeof outcomes)[number]>();
    for (const o of outcomes) if (!latestOutcome.has(o.memberKey)) latestOutcome.set(o.memberKey, o);

    const existing = new Set(
      (await prisma.member.findMany({ where: { tenantId }, select: { memberKey: true } })).map((m) => m.memberKey),
    );

    const validKeys = new Set<string>();
    let membersNew = 0;
    let membersUpdated = 0;

    for (const m of members) {
      const key = m.member_key?.trim();
      const enrollment = m.enrollment_status as EnrollmentStatus | undefined;
      if (!key || !m.first_name || !m.last_name || !enrollment || !ENROLLMENT.has(enrollment)) {
        rejected++;
        continue;
      }
      const consent: Consent = CONSENT.has(m.outreach_consent as Consent) ? (m.outreach_consent as Consent) : "unknown";
      const sourceGaps = [...new Set(m.open_gaps ?? [])];
      const openGaps = sourceGaps.filter((g) => !closed.get(key)?.has(g));

      let lastContactAt: Date | null = null;
      let lastContactOutcome: ContactOutcome | null = null;
      if (m.last_contact_at) {
        const d = toDate(m.last_contact_at); // normalised to UTC by Date
        if (isValidDate(d)) {
          lastContactAt = d;
          lastContactOutcome = OUTCOME.has(m.last_contact_outcome as ContactOutcome)
            ? (m.last_contact_outcome as ContactOutcome)
            : null;
        }
      }
      const saved = latestOutcome.get(key);
      if (saved && (!lastContactAt || saved.contactedAt > lastContactAt)) {
        lastContactAt = saved.contactedAt;
        lastContactOutcome = saved.outcome;
      }

      const data = {
        firstName: m.first_name,
        lastName: m.last_name,
        sex: m.sex ?? null,
        birthYear: m.birth_year ?? null,
        preferredLanguage: m.preferred_language ?? null,
        phone: m.phone ?? null,
        careManager: m.care_manager?.trim() || null,
        riskLevel: m.risk_level ? (RISK[m.risk_level] ?? null) : null,
        consent,
        enrollmentStatus: enrollment,
        sourceGaps,
        openGaps,
        snapshotDate: snapshot,
        lastContactAt,
        lastContactOutcome,
      };
      await prisma.member.upsert({
        where: { tenantId_memberKey: { tenantId, memberKey: key } },
        create: { tenantId, memberKey: key, ...data },
        update: data,
      });
      validKeys.add(key);
      if (existing.has(key)) membersUpdated++;
      else membersNew++;
    }

    for (const c of validClaims) {
      if (!validKeys.has(c.member_key) && !existing.has(c.member_key)) {
        rejected++; // orphan claim
        continue;
      }
      const serviceDate = toDate(c.service_date);
      const data = { receivedDate: toDate(c.received_date), note: c.note };
      await prisma.claim.upsert({
        where: {
          tenantId_memberKey_code_serviceDate: { tenantId, memberKey: c.member_key, code: c.code, serviceDate },
        },
        create: { tenantId, memberKey: c.member_key, code: c.code, serviceDate, ...data },
        update: data,
      });
    }

    const result = {
      membersRead: members.length,
      membersNew,
      membersUpdated,
      claimsRead: claims.length,
      rejected,
    };
    await prisma.ingestRun.update({
      where: { id: run.id },
      data: { status: "succeeded", finishedAt: new Date(), ...result },
    });
    return { runId: run.id, ...result };
  } catch (e) {
    await prisma.ingestRun.update({
      where: { id: run.id },
      data: { status: "failed", finishedAt: new Date(), error: e instanceof Error ? e.message : "unknown error" },
    });
    throw e;
  }
}
