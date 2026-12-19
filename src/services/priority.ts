export type RiskLevel = "Low" | "Moderate" | "High" | "Very_High";

export type PrioritizableMember = {
  memberKey: string;
  riskLevel: RiskLevel | null;
  openGaps: string[];
  lastContactAt: Date | null;
};

const RISK_RANK: Record<RiskLevel, number> = { Very_High: 1, High: 2, Moderate: 3, Low: 4 };
const UNKNOWN_RISK_RANK = 5;

const RISK_LABEL: Record<RiskLevel, string> = {
  Very_High: "Very high",
  High: "High",
  Moderate: "Moderate",
  Low: "Low",
};

/**
 * Returns the contact time to use for ordering, or null when the member should be
 * treated as never contacted. A timestamp after `asOf` is a data error, so it is ignored.
 */
export function validContactTime(lastContactAt: Date | null, asOf: Date): number | null {
  if (!lastContactAt) return null;
  const t = lastContactAt.getTime();
  if (Number.isNaN(t) || t > asOf.getTime()) return null;
  return t;
}

/**
 * Order: risk (Very High first, unknown risk last), then more open gaps,
 * then never contacted, then oldest valid contact. memberKey breaks ties so paging is stable.
 * Returns a new array.
 */
export function prioritizeMembers<T extends PrioritizableMember>(members: T[], asOf: Date): T[] {
  return [...members].sort((a, b) => {
    const risk =
      (a.riskLevel ? RISK_RANK[a.riskLevel] : UNKNOWN_RISK_RANK) -
      (b.riskLevel ? RISK_RANK[b.riskLevel] : UNKNOWN_RISK_RANK);
    if (risk !== 0) return risk;

    const gaps = b.openGaps.length - a.openGaps.length;
    if (gaps !== 0) return gaps;

    const ta = validContactTime(a.lastContactAt, asOf);
    const tb = validContactTime(b.lastContactAt, asOf);
    if (ta === null && tb !== null) return -1;
    if (ta !== null && tb === null) return 1;
    if (ta !== null && tb !== null && ta !== tb) return ta - tb;

    return a.memberKey.localeCompare(b.memberKey);
  });
}

export function priorityReason(m: PrioritizableMember, asOf: Date): string {
  const risk = m.riskLevel ? `${RISK_LABEL[m.riskLevel]} risk` : "Unknown risk";
  const n = m.openGaps.length;
  const gaps = `${n} open care gap${n === 1 ? "" : "s"}`;
  const never = validContactTime(m.lastContactAt, asOf) === null ? ", never contacted" : "";
  return `${risk} with ${gaps}${never}`;
}

const MEASURE_YEAR_END = new Date("2026-12-31T23:59:59Z");
const YEAR_END_WINDOW_DAYS = 30;

function daysUntilYearEnd(asOf: Date): number {
  return Math.ceil((MEASURE_YEAR_END.getTime() - asOf.getTime()) / 86_400_000);
}

/**
 * Prioritises the top 20 members for today's call list.
 * When fewer than 30 days remain in the measure year, gap count
 * outranks risk level so members with more closable gaps surface first.
 * Outside that window the order matches prioritizeMembers exactly.
 * Returns a new array of at most 20 members.
 */
export function prioritizeTodays20<T extends PrioritizableMember>(members: T[], asOf: Date): T[] {
  const daysLeft = daysUntilYearEnd(asOf);
  const yearEndActive = daysLeft > 0 && daysLeft < YEAR_END_WINDOW_DAYS;

  return [...members]
    .sort((a, b) => {
      if (yearEndActive) {
        // More gaps first under year-end pressure.
        const gaps = b.openGaps.length - a.openGaps.length;
        if (gaps !== 0) return gaps;
      }

      // Risk.
      const risk =
        (a.riskLevel ? RISK_RANK[a.riskLevel] : UNKNOWN_RISK_RANK) -
        (b.riskLevel ? RISK_RANK[b.riskLevel] : UNKNOWN_RISK_RANK);
      if (risk !== 0) return risk;

      // Gaps (when year-end is not active, or as tie-break when it is).
      const gaps = b.openGaps.length - a.openGaps.length;
      if (gaps !== 0) return gaps;

      // Never contacted first, then oldest contact.
      const ta = validContactTime(a.lastContactAt, asOf);
      const tb = validContactTime(b.lastContactAt, asOf);
      if (ta === null && tb !== null) return -1;
      if (ta !== null && tb === null) return 1;
      if (ta !== null && tb !== null && ta !== tb) return ta - tb;

      return a.memberKey.localeCompare(b.memberKey);
    })
    .slice(0, 20);
}

export function todays20Reason(m: PrioritizableMember, asOf: Date): string {
  const daysLeft = daysUntilYearEnd(asOf);
  const yearEndActive = daysLeft > 0 && daysLeft < YEAR_END_WINDOW_DAYS;
  const n = m.openGaps.length;
  const gaps = `${n} open care gap${n === 1 ? "" : "s"}`;
  if (yearEndActive) return `Year-end: ${gaps}, ${daysLeft} day${daysLeft === 1 ? "" : "s"} left`;
  const risk = m.riskLevel ? `${RISK_LABEL[m.riskLevel]} risk` : "Unknown risk";
  const never = validContactTime(m.lastContactAt, asOf) === null ? ", never contacted" : "";
  return `${risk} with ${gaps}${never}`;
}
