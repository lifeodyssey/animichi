/**
 * `catalog_settlement` readback and event assembly.
 *
 * One summary record per settled run, emitted as a single-line JSON object
 * through the injected sink (`console.log` in production). The field names are
 * the observability contract the sentinel collector queries with `json_get_*`;
 * renaming one is a cross-repository change.
 *
 * TRUTHFULNESS is the whole point: nothing here trusts the in-memory outcome
 * of the run. The committed-works, points and provenance counts are read back
 * from the database AFTER the run's commit, and the activation is read back
 * from the live pointer and the active snapshot's manifest — so a rolled-back
 * transaction reports zeros, a real update that leaves table totals unchanged
 * still reports its real counts, and a publish that never activated never
 * claims a snapshot.
 *
 * STRICT REDACTION: no titles, no ids beyond the run/snapshot identifiers the
 * contract itself declares, no URLs, no SQL parameters.
 */
import type { CatalogPrisma } from "../db/prisma";
import type { ObjectStore } from "../publish/object-store";
import { readPointer } from "../publish/pointer";
import { readManifest } from "../publish/snapshot-store";
import { parsePublished, parseFailures } from "../ingest/run-decode";
import { emitLine, type TelemetrySink } from "../media/telemetry";

/** The durable run-row columns the settlement verification reads back. */
export interface RunEvidence {
  /** The works this run recorded as published. */
  readonly published: readonly string[];
  /** The failure ledger's entries (reclaims included — a reclaim is a failed attempt of this run). */
  readonly failures: number;
  /** Whether the row exists at all: a run whose row never committed is zeros. */
  readonly exists: boolean;
}

/** Read back one run row's durable evidence; a missing row is the rolled-back answer. */
export async function readRunEvidence(query: CatalogPrisma, runId: string): Promise<RunEvidence> {
  const rows = await query.executor.query(
    query.builder.public.catalog_runs
      .select("published_versions", "failures")
      .where((fields, match) => match.eq(fields.run_id, runId))
      .build(),
  );
  const [row] = rows;
  if (row === undefined) return { published: [], failures: 0, exists: false };
  return {
    published: Object.keys(parsePublished(row.published_versions)),
    failures: parseFailures(row.failures).length,
    exists: true,
  };
}

/** Count bangumi rows among `ids` — a published marker only counts when its row committed. */
async function committedWorks(query: CatalogPrisma, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await query.executor.query(
    query.builder.public.bangumi.select("id")
      .where((fields, match) => match.in(fields.id, [...ids]))
      .build(),
  );
  return rows.length;
}

/** Count point rows owned by the given works. */
async function pointsOf(query: CatalogPrisma, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await query.executor.query(
    query.builder.public.points.select("id")
      .where((fields, match) => match.in(fields.bangumi_id, [...ids]))
      .build(),
  );
  return rows.length;
}

/** Count provenance rows owned by the given works (work-scope and point-scope alike carry `work_id`). */
async function provenanceOf(query: CatalogPrisma, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await query.executor.query(
    query.builder.public.catalog_provenance.select("id")
      .where((fields, match) => match.in(fields.work_id, [...ids]))
      .build(),
  );
  return rows.length;
}

/** Per-work committed counts, all read back after the commit. */
export interface WorkCounts {
  readonly committedWorks: number;
  readonly points: number;
  readonly provenance: number;
}

/** Read back the committed counts for a set of works; empty input is zeros without a query. */
export async function readWorkCounts(query: CatalogPrisma, ids: readonly string[]): Promise<WorkCounts> {
  return {
    committedWorks: await committedWorks(query, ids),
    points: await pointsOf(query, ids),
    provenance: await provenanceOf(query, ids),
  };
}

/** The live activation, verified from the pointer plus the active manifest itself. */
export interface ActivationEvidence {
  readonly activated: boolean;
  readonly snapshotId: string | null;
  readonly sourceRunId: string | null;
  /** The active snapshot's exported row counts; absent when this run is not the source. */
  readonly counts: { works: number; points: number; provenance: number } | null;
}

/**
 * Verify the activation FOR THIS RUN: the active pointer's manifest is the
 * truth, and it is this run's activation only when its `sourceRunId` is this
 * run. Another run's live snapshot is never this run's success, so the counts
 * and identifiers stay null then.
 */
export async function readActivation(store: ObjectStore, runId: string): Promise<ActivationEvidence> {
  const none: ActivationEvidence = { activated: false, snapshotId: null, sourceRunId: null, counts: null };
  const pointer = await readPointer(store);
  if (pointer.current === null) return none;
  const manifest = await readManifest(store, pointer.current).catch(() => null);
  if (manifest === null || manifest.sourceRunId !== runId) return none;
  return {
    activated: true,
    snapshotId: manifest.snapshotId,
    sourceRunId: manifest.sourceRunId,
    counts: {
      works: manifest.counts.works,
      points: manifest.counts.points,
      provenance: manifest.counts.provenance,
    },
  };
}

/** What one settlement event reports, assembled before emission. */
export interface SettlementEvent {
  readonly event: "catalog_settlement";
  readonly env: string;
  readonly kind: string;
  readonly runId: string;
  readonly utcDay: string;
  readonly batch: string | null;
  readonly due: number;
  readonly attempted: number;
  readonly committedWorks: number;
  readonly points: number;
  readonly provenance: number;
  readonly failures: number;
  readonly scanned: boolean;
  readonly activated: boolean;
  readonly imported: boolean;
  readonly snapshotId: string | null;
  readonly sourceRunId: string | null;
  readonly durationMs: number;
}

/** The inputs a run settlement event is assembled from — the verified evidence plus the scan record. */
export interface RunSettlementInput {
  readonly env: string;
  readonly kind: "daily" | "first_fill" | "canary";
  readonly runId: string;
  readonly utcDay: string;
  readonly batch: string | null;
  readonly scanned: boolean;
  readonly due: number;
  readonly attempted: number;
  readonly durationMs: number;
  /** The works the counts verify against: the batch's fixed ids, or absent for the run row's own published keys. */
  readonly works?: readonly string[];
  /** Read back the activation against the pointer; the snapshot's counts then override the per-work ones. */
  readonly store: ObjectStore | null;
  /** Count the activated snapshot's exported rows instead of per-work rows (the daily/import parity shape). */
  readonly snapshotCounts: boolean;
}

/**
 * Assemble one run settlement from verified evidence. A run whose row never
 * committed reports zero works/points/provenance; an activated run reporting
 * in snapshot scope reads the manifest's own counts, which is exactly what
 * the staging shadow import compares against.
 */
export async function assembleRunSettlement(
  query: CatalogPrisma,
  input: RunSettlementInput,
): Promise<SettlementEvent> {
  const evidence = await readRunEvidence(query, input.runId);
  const ids = input.works ?? evidence.published;
  const perWork = evidence.exists ? await readWorkCounts(query, ids) : { committedWorks: 0, points: 0, provenance: 0 };
  const activation = input.store === null
    ? { activated: false, snapshotId: null, sourceRunId: null, counts: null }
    : await readActivation(input.store, input.runId);
  const counts = input.snapshotCounts && activation.counts !== null
    ? { committedWorks: activation.counts.works, points: activation.counts.points, provenance: activation.counts.provenance }
    : perWork;
  return {
    event: "catalog_settlement",
    env: input.env,
    kind: input.kind,
    runId: input.runId,
    utcDay: input.utcDay,
    batch: input.kind === "first_fill" ? input.batch : null,
    due: input.due,
    attempted: input.attempted,
    ...counts,
    failures: evidence.failures,
    scanned: input.scanned,
    activated: activation.activated,
    imported: false,
    snapshotId: activation.snapshotId,
    sourceRunId: activation.sourceRunId,
    durationMs: input.durationMs,
  };
}

/** Emit one settlement event; the sink failure isolation lives in {@link emitLine}. */
export function emitSettlement(sink: TelemetrySink, event: SettlementEvent): void {
  emitLine(sink, { ...event });
}
