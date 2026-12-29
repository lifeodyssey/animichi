/**
 * The staging import settlement (`catalog_settlement`, kind `import`).
 *
 * Counts are read back from the database AFTER the import's activation
 * transaction committed — whole-table counts, because activation replaces the
 * staging catalog wholesale, which is exactly the exported row-count shape the
 * production activation's manifest records. That makes the shadow parity
 * comparison between the two deployments exact rather than approximate.
 *
 * The snapshot identifiers are re-read from the source's own manifest rather
 * than trusted from the import result, and an invalid import reports one
 * failure with zero counts: it is a settled import run whose validation or
 * activation failed, never a fabricated success.
 */
import type { CatalogPrisma } from "../db/prisma";
import type { ImportResult } from "../import/import-snapshot";
import type { SnapshotSource } from "../import/snapshot-source";
import { telemetryEnvironment } from "../media/telemetry";
import { emitSettlement } from "./settle";
import { utcDayOfRunId, type SettlementTelemetry } from "./emit";

/** Whole-table row counts of the imported catalog tables, read back post-commit. */
async function readCatalogTotals(query: CatalogPrisma): Promise<{ committedWorks: number; points: number; provenance: number }> {
  const works = await query.executor.query(query.builder.public.bangumi.select("id").build());
  const points = await query.executor.query(query.builder.public.points.select("id").build());
  const provenance = await query.executor.query(query.builder.public.catalog_provenance.select("id").build());
  return { committedWorks: works.length, points: points.length, provenance: provenance.length };
}

/**
 * Emit the staging import settlement for one finished daily import pass.
 * The run id keys the settlement to the UTC day — the import has no durable
 * run row of its own, and the day's re-import is the same settled run, which
 * is exactly what the collector's (env, kind, utcDay, runId) deduplication
 * keys on.
 */
export async function emitImportSettlement(
  query: CatalogPrisma,
  telemetry: SettlementTelemetry,
  source: SnapshotSource,
  result: ImportResult,
  durationMs: number,
  nowMs: () => number = Date.now,
): Promise<void> {
  try {
    const env = telemetryEnvironment(telemetry.environment);
    if (env === undefined) return;
    const runId = `import-${new Date(nowMs()).toISOString().slice(0, 10)}`;
    const event = await assembleImport(query, source, result, runId, env, durationMs);
    if (event === null) return;
    emitSettlement(telemetry.sink, event);
  } catch {
    // Settlement is observability: a verification failure drops the line, never the import.
  }
}

/**
 * The source's own manifest when the import actually landed THAT snapshot —
 * re-read rather than trusted. Two unverifiable shapes are distinguished,
 * neither of which may fabricate a failure line: a THROWN manifest read
 * propagates to the emitter's isolation (the line drops cleanly), and a
 * manifest that no longer agrees with the result — the production pointer
 * advanced between the import and this read — answers NULL, which drops the
 * emission just as cleanly. Only a genuinely invalid or failed import
 * (result.status !== "imported") emits the zero-count failure settlement.
 */
async function verifiedManifest(
  source: SnapshotSource,
  result: ImportResult,
): Promise<import("../publish/manifest").SnapshotManifest | null> {
  if (result.status !== "imported") return null;
  const manifest = await source.currentManifest();
  return manifest?.snapshotId === result.snapshotId ? manifest : null;
}

/**
 * Assemble the import settlement from verified evidence: the source's own
 * manifest plus post-commit row totals. NULL — drop the emission entirely —
 * only for a committed import the source can no longer verify: a fabricated
 * `failures: 1` line would falsify a successful import.
 */
async function assembleImport(
  query: CatalogPrisma,
  source: SnapshotSource,
  result: ImportResult,
  runId: string,
  env: string,
  durationMs: number,
): Promise<Parameters<typeof emitSettlement>[1] | null> {
  const verified = await verifiedManifest(source, result);
  if (result.status === "imported" && verified === null) return null;
  const imported = verified !== null;
  const totals = imported ? await readCatalogTotals(query) : { committedWorks: 0, points: 0, provenance: 0 };
  return {
    event: "catalog_settlement",
    env,
    kind: "import",
    runId,
    utcDay: utcDayOfRunId(runId),
    batch: null,
    due: 0,
    attempted: 0,
    committedWorks: totals.committedWorks,
    points: totals.points,
    provenance: totals.provenance,
    // The import IS the snapshot activation: its run-scoped totals are the
    // snapshot's totals, mirrored into the snapshot-scope fields the shadow
    // parity compares against the production activation's manifest counts.
    snapshotWorks: imported ? totals.committedWorks : null,
    snapshotPoints: imported ? totals.points : null,
    snapshotProvenance: imported ? totals.provenance : null,
    failures: imported ? 0 : 1,
    scanned: false,
    activated: imported,
    imported,
    snapshotId: imported ? verified.snapshotId : null,
    sourceRunId: imported ? verified.sourceRunId : null,
    durationMs,
  };
}
