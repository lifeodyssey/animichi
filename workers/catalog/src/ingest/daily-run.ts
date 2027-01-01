/**
 * Daily discovery + ingest run (#1006 AC1, AC6).
 *
 * One durable run per UTC day, keyed by a STABLE run id (daily-YYYY-MM-DD) so a
 * retry is idempotent: re-running a completed day returns the already-recorded
 * outcome instead of fetching and publishing again. The run row records the
 * discovered target set, per-source outcomes, budget use, the failures of every
 * attempt (a retry appends to that ledger), completion state, and a numeric
 * "published" marker for each work that published. The record of which version
 * a work reached is retired: the publish stopped minting versions when it
 * stopped writing `cluster_version`, so there is no version to record. A partial
 * or failed run is NEVER marked complete, and a failed work gets no marker.
 *
 * The orchestrator is a pure plan over injected ports so the run-state protocol
 * is deterministically unit-testable; the production adapter wires real
 * discovery, ingest, provenance, and raw-history persistence through the
 * CatalogDb seam (see `catalogDailyRun`).
 */
import type { Budget, BudgetLimits } from "./budgets";
import type { DiscoveryInput, DiscoveryResult } from "./discovery";
import { resumeOf } from "./run-resume";
import { freshSnapshot, runAttempt, type AttemptSnapshot } from "./run-execution";
import type { TierName, TieredWork } from "./tiers";

/** The completion state a run may reach. */
export type RunStatus = "pending" | "running" | "partial" | "failed" | "complete";

/** Per-source ingest outcome tallies for a run. */
export interface SourceOutcome {
  attempted: number;
  ok: number;
  failed: number;
  empty: number;
}

/** A work that failed at one stage of its ingest, and why. */
interface WorkFailure {
  bangumiId: string;
  stage: "fetch" | "enrich" | "quality";
  reason: string;
}

/** A stale `running` attempt reclaimed by a retry. It names no work: the run row it is recorded in names the run. */
interface ReclaimFailure {
  stage: "reclaim";
  reason: string;
}

/** A failure this run protocol records: a work's, or a reclaim's. */
export type RunFailure = WorkFailure | ReclaimFailure;

/**
 * A ledger element this code does not recognise: another version of the run
 * store, or a hand edit, recorded it. A retry carries it forward unread, and
 * only the run store writes it back, as the value it read (what that value
 * keeps: `recordedLedger` in `run-store.ts`).
 */
export interface UnrecognisedLedgerEntry {
  readonly unrecognised: unknown;
}

/** One entry of a run's failure ledger, which a retry appends to and never replaces. */
export type RunLedgerEntry = RunFailure | UnrecognisedLedgerEntry;

/** The durable snapshot a run writes when it transitions. */
export interface RunSnapshot {
  status: RunStatus;
  targets: DiscoveryResult | null;
  sources: Record<string, SourceOutcome>;
  budgetUsed: { workUsed: number; requestUsed: number };
  firstExhausted: string | null;
  failures: RunLedgerEntry[];
  /** Each work this run published, marked with the numeric marker the store keeps; a resumed row's older versions are kept as read. */
  published: Record<string, number>;
  /** When the run row was started (ms epoch); null when unknown. Drives stale reclaim. */
  startedAtMs: number | null;
  /**
   * The selection scan of the attempt that produced this snapshot: how many
   * works were due at scan time and how many the attempt actually started.
   * MEMORY-ONLY: the run store never persists it (a resumed or skipped
   * snapshot carries none), and the settlement telemetry reads its presence
   * as the proof a real candidate scan ran in this invocation — which is
   * exactly what a reused complete row and a lost-claim skip do not have.
   */
  scan?: { due: number; attempted: number };
}

/** Non-source-code knobs for the run (all caller-supplied). */
export interface RunPolicy {
  /** Daily runs only count source outcomes. Launch also records each failure and stops on refusal. */
  sourceFailures?: "record-and-stop-on-refusal";
  /** A run left `running` this long (ms) is stale and may be reclaimed. */
  staleRunningMs: number;
  /** Per-tier refresh intervals in ms. */
  tierIntervals: Record<TierName, number>;
  /** Bounded daily growth: max brand-new works admitted per run. */
  newWorkCap: number;
  /** Historical raw payloads to keep per work/source after a run. */
  keepHistory: number;
  /** The run's work and upstream-request budgets. */
  budget: BudgetLimits;
}
/** A source fetch within the run. */
export type RunSource = "bangumi" | "anitabi";

/** Per-work ingest outcome reported back to the orchestrator. */
export type RunWorkOutcome =
  | { outcome: "ingested" }
  | { outcome: "empty"; source: RunSource; reason: string }
  | { outcome: "fetchFailed"; systemRefusal?: true; egressCeiling?: true; source: RunSource; attempted: readonly RunSource[]; reason: string }
  | {
    outcome: "pipelineFailed"; stage: "enrich" | "quality"; reason: string;
    /** The points the upstream listed, when none of them could be stored: what the run's alarm reports. */
    noCoordinates?: number;
  }
  | { outcome: "exhausted" };

/**
 * The lease a successful reservation returns: the takeover's own start, stamped
 * by the database clock at the moment of the claim. `key` is the raw persisted
 * form of that stamp — the fencing token the completion write compares, so an
 * attempt whose claim another caller displaced can never overwrite the new
 * owner's row. It is exact and opaque: nothing parses or rewrites it.
 */
export interface RunLease {
  /** The lease's start as an ms epoch (what the snapshot records); null when unknown. */
  readonly atMs: number | null;
  /** The lease's raw persisted form for the fencing comparison; null for a row that never stamped one. */
  readonly key: string | null;
}

/**
 * The authoritative claim a successful reservation hands back: the lease, plus
 * the row's content AT THE MOMENT OF THE CLAIM. Everything the attempt plans
 * with — the remaining cap, the works to skip, the failure ledger it appends
 * to — comes from here and never from the pre-claim read, which a concurrent
 * attempt may have overtaken.
 */
export interface RunClaim {
  readonly lease: RunLease;
  readonly published: Record<string, number>;
  readonly failures: RunLedgerEntry[];
}

/** Ports the run plan calls; production wires these to the CatalogDb seam. */
export interface RunPorts {
  /** Read the stable run row (idempotency gate). */
  readRun: (runId: string) => Promise<RunSnapshot | null>;
  /** Reserve the run row atomically; returns the authoritative claim, or false when another invocation owns it. */
  beginRun: (runId: string) => Promise<RunClaim | false>;
  /**
   * Persist a run snapshot transition, fenced to the lease this attempt was
   * granted; true when the write hit. A false answer means the attempt lost
   * its lease — its local outcome is not the run's and must not be published.
   */
  recordRun: (runId: string, snapshot: RunSnapshot, lease: RunLease) => Promise<boolean>;
  /** Ingest one work; consumes budget and reports a per-source outcome. */
  ingestWork: (bangumiId: string, tier: TierName, budget: Budget) => Promise<RunWorkOutcome>;
  /** Bounded raw-history cleanup after the run (protects this run's evidence). */
  cleanup: (runId: string) => Promise<number>;
/**
   * Mark a stale running row failed, appending the reclaim entry to the row's
   * own ledger. The append is atomic and conditional on the row still being
   * the stale running one: the ledger gains the reclaim and loses nothing a
   * meanwhile attempt recorded.
   */
  markRunFailed: (runId: string) => Promise<void>;
}

/** Plan inputs for one run. */
export interface RunPlan {
  runId: string;
  epochMs: number;
  discovery: readonly DiscoveryInput[];
  knownIds: ReadonlySet<string>;
  tiered: readonly TieredWork[];
  policy: RunPolicy;
}

/**
 * Run the daily ingest over injected ports (pure protocol).
 *
 * The claim's readback — never the pre-claim read — is what the attempt plans
 * with: a concurrent retry may have rewritten the row between this attempt's
 * read and its claim, and the pre-claim snapshot would then miscount the
 * remaining cap and overwrite the other attempt's markers and ledger.
 */
export async function runDailyIngestWith(
  ports: RunPorts,
  plan: RunPlan,
): Promise<RunSnapshot> {
  const existing = await ports.readRun(plan.runId);
  if (existing?.status === "complete") return existing;
  const resume = resumeOf(existing, plan);
  if (resume.kind === "skip") return resume.existing;
  if (resume.kind === "stale") await ports.markRunFailed(plan.runId);
  const claim = await ports.beginRun(plan.runId);
  if (claim === false) return inFlight();
  const published = new Map(Object.entries(claim.published));
  const snapshot = await runAttempt(ports, plan, published, claim.lease.atMs);
  return recordAttempt(ports, plan.runId, snapshot, claim, claim.lease);
}

/**
 * Record the attempt with the carried ledger ahead of its own failures. Its
 * status is already decided, so an entry an earlier attempt left cannot hold a
 * recovered run at `partial`.
 */
async function recordAttempt(
  ports: RunPorts,
  runId: string,
  snapshot: AttemptSnapshot,
  claim: RunClaim,
  lease: RunLease,
): Promise<RunSnapshot> {
  const recorded: RunSnapshot = { ...snapshot, failures: [...claim.failures, ...snapshot.failures] };
  await ports.cleanup(runId);
  if (await ports.recordRun(runId, recorded, lease)) return recorded;
  // The write hit nothing: the lease is lost, so this attempt's outcome is not
  // the run's. The answer is the row's authoritative state, or a failed local
  // snapshot when even the row is gone — never this attempt's own verdict.
  const authoritative = await ports.readRun(runId);
  if (authoritative !== null) return authoritative;
  return { ...recorded, status: "failed" };
}

/** A minimal snapshot for a run owned by another live invocation. */
function inFlight(): RunSnapshot {
  return { ...freshSnapshot({ works: [], uniqueSeen: 0, knownCount: 0, newCount: 0, cappedCount: 0 }, null), status: "running" };
}
