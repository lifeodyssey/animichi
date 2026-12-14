import { branchTip, operationMeta, operationResult, type Entry, type OperationMeta, type SessionReader, type OperationResultRecord } from "@earendil-works/pi-agent-core/harness/session";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";

type OperationRange = Pick<OperationResultRecord, "operationId" | "fromTipId" | "tipId">;

export interface HistoryOperations {
  byEntry: ReadonlyMap<string, string>;
  firstSeq: ReadonlyMap<string, number>;
  unfinished: ReadonlySet<string>;
  active: readonly OperationMeta[];
  results: readonly OperationResultRecord[];
}

/** The SDK atomically replaces metadata with a result. Read metadata first to see at least one side of the commit. */
export async function historyOperations(storage: SessionReader, entries: readonly Entry[], context: Context): Promise<HistoryOperations> {
  const scanned = await storage.scanValues(operationMeta(""), context);
  const active = scanned.map(({ value }) => value).filter((value) => value.lane === "main" && value.intent.kind === "run");
  const otherLanes = new Set(scanned.filter(({ value }) => value.lane !== "main").map(({ value }) => value.operationId));
  const results = (await storage.scanValues(operationResult(""), context)).map(({ value }) => value)
    .filter((value) => value.kind === "run" && !otherLanes.has(value.operationId));
  const branch = await extendMainAncestry(storage, entries, results, context);
  const byEntry = identifyOperationEntries(branch, operationRanges(active, results, entries.at(-1)?.id ?? null));
  const unfinished = new Set(results.filter((value) => value.status !== "completed").map((value) => value.operationId));
  return { byEntry, firstSeq: firstClaimedSequence(branch, byEntry), unfinished, active, results };
}

/** Use the advanced main tip as evidence for results seen during the read. Keep the captured prefix for the transcript. */
async function extendMainAncestry(storage: SessionReader, entries: readonly Entry[], results: readonly OperationResultRecord[], context: Context): Promise<readonly Entry[]> {
  const ids = new Set(entries.map(({ id }) => id));
  if (!results.some(({ tipId, fromTipId }) => tipId !== null && tipId !== fromTipId && !ids.has(tipId))) return entries;
  const captured = entries.at(-1)?.id;
  const latest = (await storage.getValue(branchTip("main"), context))?.value;
  if (!latest || latest === captured) return entries;
  const tail = await storage.scanBranch({ start: latest, stopAtId: captured, order: "newestFirst" }, context);
  if (captured === undefined) return tail.reverse();
  return tail.at(-1)?.id === captured ? [...entries, ...tail.slice(0, -1).reverse()] : entries;
}

function operationRanges(active: readonly OperationMeta[], results: readonly OperationResultRecord[], capturedTip: string | null) {
  const operations = new Map<string, OperationRange>(active.map(({ operationId, sourceTipId }) =>
    [operationId, { operationId, fromTipId: sourceTipId, tipId: capturedTip }]));
  for (const result of results) operations.set(result.operationId, result);
  return operations.values();
}

function identifyOperationEntries(entries: readonly Entry[], operations: Iterable<OperationRange>) {
  const indices = new Map(entries.map((entry, index) => [entry.id, index]));
  const ids = new Map<string, string>();
  for (const { operationId, fromTipId, tipId } of operations) {
    const from = fromTipId === null ? -1 : indices.get(fromTipId);
    const to = tipId === null ? undefined : indices.get(tipId);
    if (from === undefined || to === undefined) continue;
    for (const entry of entries.slice(from + 1, to + 1)) ids.set(entry.id, operationId);
  }
  return ids;
}

function firstClaimedSequence(entries: readonly Entry[], byEntry: ReadonlyMap<string, string>) {
  const firstSeq = new Map<string, number>();
  for (const { id, seq } of entries) {
    const operationId = byEntry.get(id);
    if (operationId !== undefined && !firstSeq.has(operationId)) firstSeq.set(operationId, seq);
  }
  return firstSeq;
}
