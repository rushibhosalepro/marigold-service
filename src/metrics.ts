// Minimal Prometheus text-format metrics kept in memory (no dependency).
// Labels only use route patterns and fixed values, never member data or raw paths.

const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

type Hist = { buckets: number[]; sum: number; count: number };

const requests = new Map<string, number>();
const durations = new Map<string, Hist>();
const ingestRuns = new Map<string, number>();
const ingestRecords = new Map<string, number>();
const startedAt = Date.now();

const bump = (m: Map<string, number>, key: string, by = 1) => m.set(key, (m.get(key) ?? 0) + by);
const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");

export function observeRequest(method: string, route: string, status: number, seconds: number) {
  bump(requests, JSON.stringify([method, route, String(status)]));
  const key = JSON.stringify([method, route]);
  const h = durations.get(key) ?? { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
  BUCKETS.forEach((b, i) => {
    if (seconds <= b) h.buckets[i]!++;
  });
  h.sum += seconds;
  h.count++;
  durations.set(key, h);
}

export function observeIngest(
  status: "succeeded" | "failed",
  r?: { membersNew: number; membersUpdated: number; membersUnchanged: number; claimsNew: number; rejected: number },
) {
  bump(ingestRuns, status);
  if (!r) return;
  bump(ingestRecords, "members_new", r.membersNew);
  bump(ingestRecords, "members_updated", r.membersUpdated);
  bump(ingestRecords, "members_unchanged", r.membersUnchanged);
  bump(ingestRecords, "claims_new", r.claimsNew);
  bump(ingestRecords, "rejected", r.rejected);
}

export function renderMetrics(): string {
  const out: string[] = [];

  out.push("# HELP http_requests_total HTTP requests by method, route pattern and status.");
  out.push("# TYPE http_requests_total counter");
  for (const [k, v] of requests) {
    const [method, route, status] = JSON.parse(k) as string[];
    out.push(`http_requests_total{method="${esc(method!)}",route="${esc(route!)}",status="${status}"} ${v}`);
  }

  out.push("# HELP http_request_duration_seconds HTTP request duration in seconds.");
  out.push("# TYPE http_request_duration_seconds histogram");
  for (const [k, h] of durations) {
    const [method, route] = JSON.parse(k) as string[];
    const l = `method="${esc(method!)}",route="${esc(route!)}"`;
    BUCKETS.forEach((b, i) => out.push(`http_request_duration_seconds_bucket{${l},le="${b}"} ${h.buckets[i]}`));
    out.push(`http_request_duration_seconds_bucket{${l},le="+Inf"} ${h.count}`);
    out.push(`http_request_duration_seconds_sum{${l}} ${h.sum}`);
    out.push(`http_request_duration_seconds_count{${l}} ${h.count}`);
  }

  out.push("# HELP ingest_runs_total Ingest runs by outcome.");
  out.push("# TYPE ingest_runs_total counter");
  for (const [status, v] of ingestRuns) out.push(`ingest_runs_total{status="${status}"} ${v}`);

  out.push("# HELP ingest_records_total Records handled by ingest, by kind.");
  out.push("# TYPE ingest_records_total counter");
  for (const [kind, v] of ingestRecords) out.push(`ingest_records_total{kind="${kind}"} ${v}`);

  out.push("# HELP process_uptime_seconds Seconds since the process started.");
  out.push("# TYPE process_uptime_seconds gauge");
  out.push(`process_uptime_seconds ${Math.round((Date.now() - startedAt) / 1000)}`);

  return out.join("\n") + "\n";
}
