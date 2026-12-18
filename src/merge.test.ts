import { describe, expect, test } from "bun:test";
import { isUnchanged, mergeMember, parseClaim, parseMember, type GoldenMember } from "./merge";

const snap = new Date("2026-12-11");
const raw = {
  member_key: "SYN-M-1",
  first_name: "A",
  last_name: "B",
  care_manager: "Chandra P.",
  risk_level: "High",
  open_gaps: ["COL-E", "EED", "CBP"],
  last_contact_at: "2026-12-01T10:00:00-05:00",
  last_contact_outcome: "voicemail",
  outreach_consent: "granted",
  enrollment_status: "active",
};

function incoming(over: Record<string, unknown> = {}, date = snap) {
  const p = parseMember({ ...raw, ...over }, date);
  if (!p.ok) throw new Error(p.reason);
  return { source: p.source, contact: p.contact };
}
const merge = (o: Partial<Parameters<typeof mergeMember>[0]> = {}) =>
  mergeMember({ incoming: incoming(), existing: null, closedGaps: new Set(), latestOutcome: null, ...o })!;

describe("parseMember", () => {
  test("converts contact time to UTC", () => {
    expect(incoming().contact.at?.toISOString()).toBe("2026-12-01T15:00:00.000Z");
  });
  test("drops a contact time after the snapshot day", () => {
    expect(incoming({ last_contact_at: "2026-12-20T00:00:00Z" }).contact.at).toBeNull();
  });
  test("rejects a bad enrollment status and a missing key", () => {
    expect(parseMember({ ...raw, enrollment_status: "x" }, snap).ok).toBe(false);
    expect(parseMember({ ...raw, member_key: " " }, snap).ok).toBe(false);
  });
  test("unknown consent value becomes unknown", () => {
    expect(incoming({ outreach_consent: "maybe" }).source.consent).toBe("unknown");
  });
});

describe("gap closure", () => {
  test("closing claim removes the gap and keeps sourceGaps", () => {
    const m = merge({ closedGaps: new Set(["EED"]) });
    expect(m.sourceGaps).toEqual(["COL-E", "EED", "CBP"]);
    expect(m.openGaps).toEqual(["COL-E", "CBP"]);
  });
  test("same result when applied again", () => {
    const first = merge({ closedGaps: new Set(["EED"]) });
    const second = merge({ existing: first, closedGaps: new Set(["EED"]) });
    expect(isUnchanged(first, second)).toBe(true);
  });
  test("no closed gaps leaves all gaps open", () => {
    expect(merge().openGaps).toEqual(["COL-E", "EED", "CBP"]);
  });
  test("claim parsing keeps the note", () => {
    const c = parseClaim({ member_key: "k", code: "EED", service_date: "2026-12-12", received_date: "2026-12-15", note: "informational" });
    expect(c.ok && c.note).toBe("informational");
  });
});

describe("contact time and ordering", () => {
  test("re-ingesting an older snapshot keeps the newer contact", () => {
    const stored: GoldenMember = merge({
      incoming: incoming({ last_contact_at: "2026-12-15T09:00:00Z" }, new Date("2026-12-15")),
    });
    const older = merge({ incoming: incoming({ last_contact_at: "2026-12-10T09:00:00Z" }), existing: stored });
    expect(older.lastContactAt?.toISOString()).toBe("2026-12-15T09:00:00.000Z");
    expect(older.snapshotDate.toISOString().slice(0, 10)).toBe("2026-12-15");
  });
  test("an older snapshot does not overwrite source fields", () => {
    const stored = merge({ incoming: incoming({ outreach_consent: "revoked" }, new Date("2026-12-15")) });
    const older = merge({ incoming: incoming({ outreach_consent: "granted" }), existing: stored });
    expect(older.consent).toBe("revoked");
  });
  test("a saved outcome newer than the export is kept", () => {
    const m = merge({ latestOutcome: { contactedAt: new Date("2026-12-17T12:00:00Z"), outcome: "reached" } });
    expect(m.lastContactAt?.toISOString()).toBe("2026-12-17T12:00:00.000Z");
    expect(m.lastContactOutcome).toBe("reached");
  });
  test("a newer snapshot revokes consent", () => {
    const stored = merge();
    const newer = merge({ incoming: incoming({ outreach_consent: "revoked" }, new Date("2026-12-20")), existing: stored });
    expect(newer.consent).toBe("revoked");
  });
  test("same snapshot twice is unchanged", () => {
    const first = merge();
    expect(isUnchanged(first, merge({ existing: first }))).toBe(true);
  });
});
