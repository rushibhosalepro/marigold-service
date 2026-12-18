import type { Consent, ContactOutcome, EnrollmentStatus, RiskLevel } from "../generated/prisma/client";

// Pure merge logic. No I/O, so it can be unit tested.

export type RawMember = {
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

export type SourceFields = {
  firstName: string;
  lastName: string;
  sex: string | null;
  birthYear: number | null;
  preferredLanguage: string | null;
  phone: string | null;
  careManager: string | null;
  riskLevel: RiskLevel | null;
  consent: Consent;
  enrollmentStatus: EnrollmentStatus;
  sourceGaps: string[];
  snapshotDate: Date;
};

export type GoldenMember = SourceFields & {
  openGaps: string[];
  lastContactAt: Date | null;
  lastContactOutcome: ContactOutcome | null;
};

export type ContactEvent = { at: Date | null; outcome: ContactOutcome | null };

const RISK: Record<string, RiskLevel> = { Low: "Low", Moderate: "Moderate", High: "High", "Very High": "Very_High" };
const CONSENT = new Set<string>(["granted", "revoked", "unknown"]);
const ENROLLMENT = new Set<string>(["active", "pending", "deceased"]);
const OUTCOME = new Set<string>(["reached", "voicemail", "no_answer", "wrong_number"]);

const DAY_MS = 24 * 60 * 60 * 1000;

export const isValidDate = (d: Date) => !Number.isNaN(d.getTime());
export const endOfDay = (d: Date) => new Date(d.getTime() + DAY_MS - 1);

export type ParsedMember =
  | { ok: true; memberKey: string; source: SourceFields; contact: ContactEvent }
  | { ok: false; reason: string };

/** Validates and normalises one exported member row. */
export function parseMember(raw: RawMember, snapshotDate: Date): ParsedMember {
  const memberKey = raw.member_key?.trim();
  if (!memberKey) return { ok: false, reason: "missing_member_key" };
  if (!raw.first_name || !raw.last_name) return { ok: false, reason: "missing_name" };
  if (!raw.enrollment_status || !ENROLLMENT.has(raw.enrollment_status)) {
    return { ok: false, reason: "invalid_enrollment_status" };
  }
  if (!isValidDate(snapshotDate)) return { ok: false, reason: "invalid_snapshot_date" };

  const gaps = Array.isArray(raw.open_gaps) ? raw.open_gaps : [];
  const sourceGaps = [...new Set(gaps.filter((g): g is string => typeof g === "string" && g.trim() !== "").map((g) => g.trim()))];

  // Contact time is normalised to UTC. A time after the snapshot day cannot be real, so it is dropped.
  let at: Date | null = null;
  if (raw.last_contact_at) {
    const d = new Date(raw.last_contact_at);
    if (isValidDate(d) && d.getTime() <= endOfDay(snapshotDate).getTime()) at = d;
  }
  const outcome = at && OUTCOME.has(raw.last_contact_outcome ?? "") ? (raw.last_contact_outcome as ContactOutcome) : null;

  return {
    ok: true,
    memberKey,
    contact: { at, outcome },
    source: {
      firstName: raw.first_name,
      lastName: raw.last_name,
      sex: raw.sex ?? null,
      birthYear: typeof raw.birth_year === "number" ? raw.birth_year : null,
      preferredLanguage: raw.preferred_language ?? null,
      phone: raw.phone ?? null,
      careManager: raw.care_manager?.trim() || null,
      riskLevel: raw.risk_level ? (RISK[raw.risk_level] ?? null) : null,
      consent: CONSENT.has(raw.outreach_consent ?? "") ? (raw.outreach_consent as Consent) : "unknown",
      enrollmentStatus: raw.enrollment_status as EnrollmentStatus,
      sourceGaps,
      snapshotDate,
    },
  };
}

export type StoredMember = GoldenMember;

export type MergeInput = {
  /** Fields from the incoming export, or null when only claims changed. */
  incoming: { source: SourceFields; contact: ContactEvent } | null;
  existing: StoredMember | null;
  /** Gap codes closed by any stored or incoming qualifying claim. */
  closedGaps: Set<string>;
  /** Newest outcome saved through the API. */
  latestOutcome: { contactedAt: Date; outcome: ContactOutcome } | null;
};

/**
 * Builds the golden record.
 * - Source fields come from the newest snapshot. An older snapshot never overwrites a newer one.
 * - openGaps = sourceGaps minus closed gaps, recomputed every time.
 * - lastContactAt is the newest valid event: export value, previously stored value, or saved outcome.
 */
export function mergeMember({ incoming, existing, closedGaps, latestOutcome }: MergeInput): GoldenMember | null {
  const stale = !!(incoming && existing && existing.snapshotDate.getTime() > incoming.source.snapshotDate.getTime());
  const source: SourceFields | null = incoming && !stale ? incoming.source : existing;
  if (!source) return null;

  const candidates: { at: Date; outcome: ContactOutcome | null; rank: number }[] = [];
  if (incoming?.contact.at) candidates.push({ at: incoming.contact.at, outcome: incoming.contact.outcome, rank: 1 });
  if (existing?.lastContactAt && existing.lastContactAt.getTime() <= endOfDay(existing.snapshotDate).getTime()) {
    candidates.push({ at: existing.lastContactAt, outcome: existing.lastContactOutcome, rank: 1 });
  }
  if (latestOutcome) candidates.push({ at: latestOutcome.contactedAt, outcome: latestOutcome.outcome, rank: 2 });

  let best: (typeof candidates)[number] | null = null;
  for (const c of candidates) {
    if (!best || c.at.getTime() > best.at.getTime() || (c.at.getTime() === best.at.getTime() && c.rank > best.rank)) best = c;
  }

  return {
    firstName: source.firstName,
    lastName: source.lastName,
    sex: source.sex,
    birthYear: source.birthYear,
    preferredLanguage: source.preferredLanguage,
    phone: source.phone,
    careManager: source.careManager,
    riskLevel: source.riskLevel,
    consent: source.consent,
    enrollmentStatus: source.enrollmentStatus,
    sourceGaps: source.sourceGaps,
    snapshotDate: source.snapshotDate,
    openGaps: source.sourceGaps.filter((g) => !closedGaps.has(g)),
    lastContactAt: best?.at ?? null,
    lastContactOutcome: best?.outcome ?? null,
  };
}

const sameDate = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** True when writing `next` over `prev` would change nothing. */
export function isUnchanged(prev: GoldenMember, next: GoldenMember): boolean {
  return (
    prev.firstName === next.firstName &&
    prev.lastName === next.lastName &&
    prev.sex === next.sex &&
    prev.birthYear === next.birthYear &&
    prev.preferredLanguage === next.preferredLanguage &&
    prev.phone === next.phone &&
    prev.careManager === next.careManager &&
    prev.riskLevel === next.riskLevel &&
    prev.consent === next.consent &&
    prev.enrollmentStatus === next.enrollmentStatus &&
    sameList(prev.sourceGaps, next.sourceGaps) &&
    sameList(prev.openGaps, next.openGaps) &&
    sameDate(prev.snapshotDate, next.snapshotDate) &&
    sameDate(prev.lastContactAt, next.lastContactAt) &&
    prev.lastContactOutcome === next.lastContactOutcome
  );
}

export type RawClaim = {
  member_key?: string;
  code?: string;
  service_date?: string;
  received_date?: string;
  note?: string;
};

export type ParsedClaim =
  | { ok: true; memberKey: string; code: string; serviceDate: Date; receivedDate: Date; note: string }
  | { ok: false; reason: string };

export function parseClaim(raw: RawClaim): ParsedClaim {
  const memberKey = raw.member_key?.trim();
  const code = raw.code?.trim();
  if (!memberKey || !code || !raw.service_date || !raw.received_date || !raw.note) {
    return { ok: false, reason: "missing_claim_field" };
  }
  const service = new Date(raw.service_date);
  const received = new Date(raw.received_date);
  if (!isValidDate(service) || !isValidDate(received)) return { ok: false, reason: "invalid_claim_date" };
  // Stored as calendar dates, so normalise to UTC midnight.
  const dayOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const serviceDate = dayOf(service);
  const receivedDate = dayOf(received);
  return { ok: true, memberKey, code, serviceDate, receivedDate, note: raw.note.trim() };
}

export const CLOSING_NOTE = "closes_gap";
