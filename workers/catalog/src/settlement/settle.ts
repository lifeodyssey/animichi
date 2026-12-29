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
  // A THROWING manifest read — the store dropped the object, a transport
  // error, a corruption — is not a missing activation: it means the truth is
  // UNVERIFIABLE, so the error propagates into the emitter's isolation and
  // the settlement line drops cleanly. Fabricating `activated: false` here
  // falsified successful publications as inactivations; only a genuinely
  // missing manifest object or another run's source is the none answer.
  const manifest = await readManifest(store, pointer.current);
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
  /**
   * THIS RUN's post-commit readback counts, always run-scoped: the works this
   * run published (or the batch's fixed ids), never the activated snapshot's
   * totals — so `committedWorks === due` stays the truth of a settled run even
   * when the catalog already holds pre-existing rows, and a `first_fill` batch
   * reports exactly its own seven.
   */
  readonly committedWorks: number;
  readonly points: number;
  readonly provenance: number;
  /**
   * The ACTIVATED SNAPSHOT's totals, a separate scope from the run's own
   * counts: the live active manifest's exported row counts when this run's
   * activation is verified (production `daily` and `first_fill` batch C),
   * the imported catalog's post-commit totals on a staging `import`, and null
   * everywhere else. The staging shadow parity compares THESE, never the
   * run-scoped counts.
   */
  readonly snapshotWorks: number | null;
  readonly snapshotPoints: number | null;
  readonly snapshotProvenance: number | null;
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
  /**
   * The works due at scan time — omitted ONLY by the fresh-activation retry,
   * which scanned nothing itself: the assembly then derives it from the run
   * row's published works, because that retry settles exactly the works the
   * completed run committed (`committedWorks === due` by construction), and
   * `scanned` derives as `published.length === 0` — an empty completed run
   * reports the truth of its genuine empty scan, a non-empty retry reports
   * false, so `validSync` holds in both cases.
   */
  readonly due?: number;
  readonly attempted: number;
  readonly durationMs: number;
  /** The works the counts verify against: the batch's fixed ids, or absent for the run row's own published keys. */
  readonly works?: readonly string[];
  /** Read back the activation against the pointer; its manifest counts then populate the snapshot-scope fields. */
  readonly store: ObjectStore | null;
}

/**
 * Assemble one run settlement from verified evidence. A run whose row never
 * committed reports zero works/points/provenance; the run-scoped counts are
 * ALWAYS the run's own readback, and the activated snapshot's manifest counts
 * live in their own `snapshotWorks`/`snapshotPoints`/`snapshotProvenance`
 * fields — never overriding the run's truth, never absent when the activation
 * is real.
 */
/** The zero-counts answer of a run whose row never committed — no query is even asked. */
const NO_COUNTS: WorkCounts = { committedWorks: 0, points: 0, provenance: 0 };

/** The inactivation answer of a pass with no store to verify against. */
const NO_ACTIVATION: ActivationEvidence = { activated: false, snapshotId: null, sourceRunId: null, counts: null };

export async function assembleRunSettlement(
  query: CatalogPrisma,
  input: RunSettlementInput,
): Promise<SettlementEvent> {
  const evidence = await readRunEvidence(query, input.runId);
  const ids = input.works ?? evidence.published;
  const perWork = evidence.exists ? await readWorkCounts(query, ids) : NO_COUNTS;
  const activation = input.store === null ? NO_ACTIVATION : await readActivation(input.store, input.runId);
  const scanless = input.due === undefined;
  return {
    event: "catalog_settlement",
    env: input.env,
    kind: input.kind,
    runId: input.runId,
    utcDay: input.utcDay,
    batch: input.kind === "first_fill" ? input.batch : null,
    due: input.due ?? evidence.published.length,
    attempted: input.attempted,
    ...perWork,
    ...snapshotScope(activation),
    failures: evidence.failures,
    scanned: input.scanned || (scanless && evidence.published.length === 0),
    activated: activation.activated,
    imported: false,
    snapshotId: activation.snapshotId,
    sourceRunId: activation.sourceRunId,
    durationMs: input.durationMs,
  };
}

/** The snapshot scope of one verified activation: the manifest's own totals, or nulls when there is no activation. */
function snapshotScope(activation: ActivationEvidence): Pick<SettlementEvent, "snapshotWorks" | "snapshotPoints" | "snapshotProvenance"> {
  return {
    snapshotWorks: activation.counts?.works ?? null,
    snapshotPoints: activation.counts?.points ?? null,
    snapshotProvenance: activation.counts?.provenance ?? null,
  };
}

/** Emit one settlement event; the sink failure isolation lives in {@link emitLine}. */
export function emitSettlement(sink: TelemetrySink, event: SettlementEvent): void {
  emitLine(sink, { ...event });
}
