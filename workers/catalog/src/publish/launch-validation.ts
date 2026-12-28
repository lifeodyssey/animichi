/**
 * The launch fill's candidate validation: the operations document
 * (`docs/ops/anitabi-egress.md` §"Production's first catalog seed") pins the
 * publication rule — publish only after all works pass validation — and this
 * module is what "pass validation" means.
 *
 * Built on the publish pipeline's own `validateExport` — allowlist and
 * object-hash checks — the launch validation adds the fill's guarantees, over
 * EVERY exported object kind:
 *
 *   1. all six object kinds are present, none of them empty;
 *   2. every one of the 21 launch works is exported AND carries at least one
 *      point row in the candidate — the export is already past the quality
 *      gate, the cross-work duplicate merge and the point-reference pruning,
 *      so a work whose points all fell out is empty here and the publish
 *      refuses rather than activate a snapshot the fill can never complete
 *      against;
 *   3. referential integrity in BOTH directions the export can break: no
 *      point, media, series-edge, alias or provenance row references a work
 *      the candidate does not export; no point-scope provenance entity or
 *      media asset references a point the candidate does not export; and no
 *      exported launch work is missing its work-scope provenance row, which
 *      is the fill's evidence the ingest actually committed.
 *
 * The pruning on the export path (`./export-prune`) is what makes guarantee 3
 * reachable at all: the gate legitimately drops points, and without the prune
 * their provenance and media rows would deadlock every publication. The
 * validation stays strict because the prune is structural — anything still
 * dangling after it is corruption, not a gate casualty.
 */
import { LAUNCH_WORK_IDS } from "../ingest/launch-works";
import { validateExport, type ValidationVerdict } from "./snapshot";
import type { CandidateExport, ExportKind } from "./candidate-export";

/** The six object kinds every snapshot carries. */
const REQUIRED_KINDS: readonly ExportKind[] = ["works", "points", "aliases", "series", "provenance", "media"];

/**
 * The launch candidate validation. Async because the base validation is;
 * every launch-specific check here is synchronous over the candidate's rows.
 */
export async function launchValidation(export_: CandidateExport): Promise<ValidationVerdict> {
  const base = await validateExport(export_);
  if (!base.valid) return base;
  const kinds = new Map(export_.objects.map((object) => [object.kind, object]));
  const missing = REQUIRED_KINDS.filter((kind) => !kinds.has(kind));
  if (missing.length > 0) return { valid: false, reason: "candidate missing object kinds: " + missing.join(", ") };
  const rows = new Map<ExportKind, readonly Record<string, unknown>[]>();
  for (const kind of REQUIRED_KINDS) rows.set(kind, rowsOf(export_, kind));
  return verifyCandidateRows(rows);
}

/**
 * The kinds a valid launch fill can never leave empty: the works themselves,
 * their points, and their provenance — each structurally guaranteed by every
 * work's ingest. Aliases, series and media are deliberately NOT among them:
 * the fill ingests no thumbnails and a launch work may honestly carry no
 * alias or relation, so those kinds are validated for presence and reference
 * integrity, never for non-emptiness.
 */
const NONEMPTY_KINDS: readonly ExportKind[] = ["works", "points", "provenance"];

/** Every row-level launch guarantee over the candidate's decoded objects. */
function verifyCandidateRows(rows: ReadonlyMap<ExportKind, readonly Record<string, unknown>[]>): ValidationVerdict {
  const empty = NONEMPTY_KINDS.find((kind) => (rows.get(kind) ?? []).length === 0);
  if (empty !== undefined) return { valid: false, reason: "candidate carries an empty " + empty + " object" };
  const workIds = new Set(fieldOf(rows, "works", "id"));
  const pointIds = new Set(fieldOf(rows, "points", "id"));
  const checks = referenceChecks(rows, workIds, pointIds);
  for (const check of checks) {
    const verdict = check();
    if (!verdict.valid) return verdict;
  }
  return { valid: true };
}

/** The individual referential guarantees, in diagnosis-friendly order. */
function referenceChecks(
  rows: ReadonlyMap<ExportKind, readonly Record<string, unknown>[]>,
  workIds: ReadonlySet<string>,
  pointIds: ReadonlySet<string>,
): readonly (() => ValidationVerdict)[] {
  return [
    () => launchWorksPresent(rows, workIds),
    () => noDangling(rows, "points", "bangumiId", workIds, "point references unexported work: "),
    () => noDangling(rows, "aliases", "bangumiId", workIds, "alias references unexported work: "),
    () => noDanglingSeries(rows, workIds),
    () => noDanglingMedia(rows, pointIds),
    () => noDanglingProvenance(rows, workIds, pointIds),
    () => provenancePresent(rows, workIds),
  ];
}

/** Guarantee 2: every launch work is exported with at least one candidate point. */
function launchWorksPresent(
  rows: ReadonlyMap<ExportKind, readonly Record<string, unknown>[]>,
  workIds: ReadonlySet<string>,
): ValidationVerdict {
  const pointOwners = fieldOf(rows, "points", "bangumiId");
  for (const id of LAUNCH_WORK_IDS) {
    if (!workIds.has(id)) return { valid: false, reason: "launch work missing from candidate: " + id };
    if (!pointOwners.includes(id)) {
      return { valid: false, reason: "launch work carries no publishable point in candidate: " + id };
    }
  }
  return { valid: true };
}

/** No row of `kind` references a work id outside the export. */
function noDangling(
  rows: ReadonlyMap<ExportKind, readonly Record<string, unknown>[]>,
  kind: ExportKind,
  field: string,
  workIds: ReadonlySet<string>,
  label: string,
): ValidationVerdict {
  const stray = fieldOf(rows, kind, field).find((owner) => !workIds.has(owner));
  return stray === undefined ? { valid: true } : { valid: false, reason: label + stray };
}

/** A series edge is dangling when either endpoint falls outside the exported works. */
function noDanglingSeries(
  rows: ReadonlyMap<ExportKind, readonly Record<string, unknown>[]>,
  workIds: ReadonlySet<string>,
): ValidationVerdict {
  for (const row of rows.get("series") ?? []) {
    const stray = seriesStrayEndpoint(row, workIds);
    if (stray !== undefined) return { valid: false, reason: "series edge references unexported work: " + stray };
  }
  return { valid: true };
}

/** The unexported endpoint of one series edge row, if either end dangles. */
function seriesStrayEndpoint(row: Record<string, unknown>, workIds: ReadonlySet<string>): string | undefined {
  for (const field of ["fromBangumiId", "toBangumiId"] as const) {
    const endpoint = row[field];
    if (typeof endpoint === "string" && !workIds.has(endpoint)) return endpoint;
  }
  return undefined;
}

/** A media asset is dangling when the point it belongs to is not exported. */
function noDanglingMedia(
  rows: ReadonlyMap<ExportKind, readonly Record<string, unknown>[]>,
  pointIds: ReadonlySet<string>,
): ValidationVerdict {
  const stray = fieldOf(rows, "media", "pointId").find((point) => !pointIds.has(point));
  return stray === undefined ? { valid: true } : { valid: false, reason: "media references unexported point: " + stray };
}

/** Provenance integrity: work references resolve, and point-scope entities resolve to exported points. */
function noDanglingProvenance(
  rows: ReadonlyMap<ExportKind, readonly Record<string, unknown>[]>,
  workIds: ReadonlySet<string>,
  pointIds: ReadonlySet<string>,
): ValidationVerdict {
  for (const row of rows.get("provenance") ?? []) {
    const workId = row.workId;
    if (typeof workId === "string" && !workIds.has(workId)) {
      return { valid: false, reason: "provenance references unexported work: " + workId };
    }
    const verdict = pointEntityVerdict(row, pointIds);
    if (!verdict.valid) return verdict;
  }
  return { valid: true };
}

/** A point-scope provenance entity must resolve to an exported point. */
function pointEntityVerdict(row: Record<string, unknown>, pointIds: ReadonlySet<string>): ValidationVerdict {
  const entity = row.entityId;
  if (row.scope === "point" && typeof entity === "string" && !pointIds.has(entity)) {
    return { valid: false, reason: "provenance references unexported point: " + entity };
  }
  return { valid: true };
}

/** Every exported work carries its work-scope provenance row — the ingest evidence. */
function provenancePresent(
  rows: ReadonlyMap<ExportKind, readonly Record<string, unknown>[]>,
  workIds: ReadonlySet<string>,
): ValidationVerdict {
  const owners = new Set(
    (rows.get("provenance") ?? [])
      .filter((row) => row.scope === "work")
      .map((row) => row.workId)
      .filter(isString),
  );
  for (const workId of workIds) {
    if (!owners.has(workId)) return { valid: false, reason: "work carries no work-scope provenance in candidate: " + workId };
  }
  return { valid: true };
}

/** One object's values of a string field across all rows (ids are strings throughout the catalog). */
function fieldOf(rows: ReadonlyMap<ExportKind, readonly Record<string, unknown>[]>, kind: ExportKind, field: string): readonly string[] {
  return (rows.get(kind) ?? []).map((row) => row[field]).filter(isString);
}

/** Narrow an exported row field to a string reference. */
function isString(value: unknown): value is string {
  return typeof value === "string";
}

/** Decode one object kind's rows from the candidate's bytes at this boundary. */
function rowsOf(export_: CandidateExport, kind: ExportKind): readonly Record<string, unknown>[] {
  const object = export_.objects.find((entry) => entry.kind === kind);
  if (object === undefined) return [];
  return JSON.parse(new TextDecoder().decode(object.body)) as readonly Record<string, unknown>[];
}
