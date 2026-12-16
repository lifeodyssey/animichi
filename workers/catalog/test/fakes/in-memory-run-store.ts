import type { RunClaim, RunLease, RunLedgerEntry, RunPorts, RunSnapshot, RunWorkOutcome } from "../../src/ingest/daily-run";
import { canSpendWork } from "../../src/ingest/budgets";

/**
 * An in-memory `catalog_runs` store implementing the SAME contract the real
 * run-store states in SQL, so the run protocol can be exercised end to end —
 * retries, stale takeovers and concurrent claims included — without a database.
 *
 * The contract, exactly as `src/ingest/run-store.ts` writes it:
 *   - the claim is atomic: a row already `running` or `complete` cannot be
 *     claimed, and the claim re-stamps the lease with the store's own clock;
 *   - the stale-to-failed mark applies only while the row is still the stale
 *     running one — measured by the STORE's clock, never the caller's;
 *   - the completion write is fenced: it lands only while the row still
 *     carries the lease the writing attempt was granted, and says whether it
 *     hit, because the protocol refuses to publish a write that landed nowhere;
 *   - the claim reads the row back: the attempt plans from the authoritative
 *     content AT the moment of the claim, never from its pre-claim read, so a
 *     retry that raced a concurrent attempt's write cannot miscount the cap or
 *     clobber the other attempt's markers.
 *
 * `ingestWork` charges the budget the way `ingestRunWork` does (one work, two
 * requests) and the harness records every ingestion across attempts, because
 * the day's ceiling binds the run id, not one invocation.
 */

/** One persisted run row as the fake keeps it. */
export interface FakeRunRow {
  status: RunSnapshot["status"];
  leaseKey: string | null;
  startedAtMs: number | null;
  published: Record<string, number>;
  failures: RunLedgerEntry[];
}

export interface InMemoryRunStore {
  /** The ports to hand the run protocol. */
  readonly ports: RunPorts;
  /** The row for one run id, or null when none exists. */
  row(runId: string): FakeRunRow | null;
  /** Seed a row as an earlier attempt left it. */
  plant(runId: string, row: FakeRunRow): void;
  /** Move the store's own clock; the lease clock and the staleness measurement both read it. */
  setClock(epochMs: number): void;
  /** Every work ingested under any run id, in order. */
  readonly ingested: string[];
  /** Outcomes scripted per bangumi id; an unlisted work ingests cleanly. */
  script(outcomes: Readonly<Record<string, RunWorkOutcome>>): void;
  /** Replace the ingestWork port (races script their own timing). */
  replaceIngest(impl: RunPorts["ingestWork"]): void;
  /** Restore the default ingest after a replacement. */
  restoreIngest(): void;
}

/** A store whose clock starts at `epochMs` and whose staleness window is `staleRunningMs`. */
export function inMemoryRunStore(epochMs: number, staleRunningMs: number): InMemoryRunStore {
  const rows = new Map<string, FakeRunRow>();
  const ingested: string[] = [];
  let clock = epochMs;
  let scripted: Readonly<Record<string, RunWorkOutcome>> = {};
  const fallback = defaultIngest(ingested, () => scripted);
  const state = { ingest: fallback };

  const ports: RunPorts = {
    readRun: (runId) => Promise.resolve(readSnapshot(rows.get(runId))),
    beginRun: (runId) => Promise.resolve(claim(rows, runId, clock)),
    recordRun: (runId, snapshot, lease) => Promise.resolve(record(rows.get(runId), snapshot, lease)),
    ingestWork: (bangumiId, tier, budget) => state.ingest(bangumiId, tier, budget),
    cleanup: () => Promise.resolve(0),
    markRunFailed: (runId) => {
      markStale(rows.get(runId), clock, staleRunningMs);
      return Promise.resolve();
    },
  };

  return {
    ports,
    row: (runId) => rows.get(runId) ?? null,
    plant: (runId, row) => { rows.set(runId, { ...row }); },
    setClock: (epoch) => { clock = epoch; },
    ingested,
    script: (outcomes) => { scripted = outcomes; },
    replaceIngest: (impl) => { state.ingest = impl; },
    restoreIngest: () => { state.ingest = fallback; },
  };
}

/** The default per-work ingest: exhaust like `ingestRunWork` when nothing fits, else charge the budget and report. */
function defaultIngest(ingested: string[], scripted: () => Readonly<Record<string, RunWorkOutcome>>): RunPorts["ingestWork"] {
  return (bangumiId, _tier, budget) => {
    if (!canSpendWork(budget)) return Promise.resolve({ outcome: "exhausted" });
    budget.spend({ work: 1, requests: 2 });
    ingested.push(bangumiId);
    return Promise.resolve(scripted()[bangumiId] ?? { outcome: "ingested" });
  };
}

/** The read gate's view of a row. */
function readSnapshot(row: FakeRunRow | undefined): RunSnapshot | null {
  if (row === undefined) return null;
  return {
    status: row.status,
    targets: null,
    sources: {},
    budgetUsed: { workUsed: 0, requestUsed: 0 },
    firstExhausted: null,
    failures: [...row.failures],
    published: { ...row.published },
    startedAtMs: row.startedAtMs,
  };
}

/**
 * The atomic claim: a running or complete row is untouchable; anything else is
 * re-stamped and taken. The readback IS the contract — the caller plans from
 * what the row carries at the moment of the claim, exactly as the real
 * `UPDATE ... RETURNING published_versions, failures` hands it back.
 */
function claim(rows: Map<string, FakeRunRow>, runId: string, clock: number): RunClaim | false {
  const row = rows.get(runId);
  if (row !== undefined && (row.status === "running" || row.status === "complete")) return false;
  const leaseKey = new Date(clock).toISOString();
  const claimResult: RunClaim = {
    lease: { atMs: clock, key: leaseKey },
    published: { ...(row?.published ?? {}) },
    failures: [...(row?.failures ?? [])],
  };
  const claimed: FakeRunRow = row ?? { status: "running", leaseKey: null, startedAtMs: null, published: {}, failures: [] };
  claimed.status = "running";
  claimed.leaseKey = leaseKey;
  claimed.startedAtMs = clock;
  rows.set(runId, claimed);
  return claimResult;
}

/**
 * The fenced completion write: a lease mismatch, or a row no longer running,
 * is a no-op — never a clobber; the hit is reported. The running guard is the
 * contract too: between the stale-to-failed mark and the takeover's re-stamp
 * the row still carries the zombie lease's exact timestamp, and only the
 * status says the attempt lost the run.
 */
function record(row: FakeRunRow | undefined, snapshot: RunSnapshot, lease: RunLease): boolean {
  if (row === undefined || row.leaseKey !== lease.key || row.status !== "running") return false;
  row.status = snapshot.status;
  row.published = { ...snapshot.published };
  row.failures = [...snapshot.failures];
  return true;
}

/**
 * The stale-only mark: a fresh lease or a non-running row matches nothing. The
 * append IS the contract — the row's own ledger gains the reclaim entry and
 * keeps everything a meanwhile attempt recorded, exactly as the real
 * `coalesce(failures, '[]') || $entry` append does.
 */
function markStale(row: FakeRunRow | undefined, clock: number, staleRunningMs: number): void {
  if (row?.status !== "running") return;
  const started = row.startedAtMs;
  const stale = clock - (started ?? Number.NEGATIVE_INFINITY) > staleRunningMs;
  if (!stale) return;
  row.status = "failed";
  row.failures = [...row.failures, { stage: "reclaim", reason: "stale-reclaimed" }];
}
