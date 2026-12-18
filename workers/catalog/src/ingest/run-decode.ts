/**
 * The run row's read-back decoding: how the `catalog_runs` columns become the
 * protocol's snapshot, claim and lease. Split from `run-store.ts` so the store
 * is the statements and this module is their deserialization (#1006).
 */
import type { RunFailure, RunLedgerEntry, RunSnapshot } from "./daily-run";

/** The `catalog_runs` columns the read gate and the claim projection select. */
export interface RunRow extends Record<string, unknown> {
  status: string;
  started_at: string | null;
  published_versions: unknown;
  failures: unknown;
}

/** Coerce a catalog_runs row into a snapshot for the protocol's read gate. */
export function snapshotOf(row: RunRow): RunSnapshot | null {
  if (typeof row.status !== "string") return null;
  return {
    status: row.status as RunSnapshot["status"],
    targets: null,
    sources: {},
    budgetUsed: { workUsed: 0, requestUsed: 0 },
    firstExhausted: null,
    failures: parseFailures(row.failures),
    published: parsePublished(row.published_versions),
    startedAtMs: parseStartedAt(row.started_at),
  };
}

/** Read the recorded `failures` JSONB back as the run's ledger; a NULL column is an empty one. */
export function parseFailures(value: unknown): RunLedgerEntry[] {
  return Array.isArray(value) ? value.map(ledgerEntry) : [];
}

/**
 * One recorded ledger element. A failure in the shape this store writes is read
 * as one, and a reclaim entry is read without the run id an older store wrote
 * into its `bangumiId`, so the next write records the reclaim without it. Any
 * other element is carried unread, to be written back as the value it was read
 * as ({@link recordedLedger} says what that value keeps).
 */
export function ledgerEntry(value: unknown): RunLedgerEntry {
  return recognisedFailure(value) ?? { unrecognised: value };
}

/** The failure an element records when it has the shape this store writes; null for anything else. */
function recognisedFailure(value: unknown): RunFailure | null {
  if (!isRecord(value) || !hasOnlyFailureKeys(value) || typeof value.reason !== "string") return null;
  if (value.stage === "reclaim") return { stage: "reclaim", reason: value.reason };
  if (!isWorkStage(value.stage) || typeof value.bangumiId !== "string") return null;
  return { bangumiId: value.bangumiId, stage: value.stage, reason: value.reason };
}

/** The keys a failure this store writes carries; a reclaim's `bangumiId` is the run id an older store put there. */
const FAILURE_KEYS: ReadonlySet<string> = new Set(["bangumiId", "stage", "reason"]);

/** Whether an element carries no key beyond those a failure this store writes carries. */
function hasOnlyFailureKeys(value: Record<string, unknown>): boolean {
  return Object.keys(value).every((key) => FAILURE_KEYS.has(key));
}

/** The stages a work's own failure is recorded at. */
function isWorkStage(value: unknown): value is "fetch" | "enrich" | "quality" {
  return value === "fetch" || value === "enrich" || value === "quality";
}

/** Read the recorded `published_versions` JSONB as the published-work map (any numeric value), else empty. */
export function parsePublished(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const out: Record<string, number> = {};
  for (const key of Object.keys(value)) {
    const marker = value[key];
    if (typeof marker === "number") out[key] = marker;
  }
  return out;
}

/** Coerce a timestamptz started_at (string or Date) to an ms epoch, else null. */
export function parseStartedAt(value: unknown): number | null {
  if (value instanceof Date) return isValidDate(value) ? value.getTime() : null;
  if (typeof value === "string" && value.length > 0) {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

function isValidDate(value: Date): boolean {
  return !Number.isNaN(value.getTime());
}

/** A narrow object guard for JSONB payloads read back from the driver. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
