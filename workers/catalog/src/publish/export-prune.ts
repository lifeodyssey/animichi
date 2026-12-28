/**
 * Referential pruning of the export rows the spot quality gate drops
 * (owner decision 2026-12-29, PR #2299 r2).
 *
 * The quality gate (`./spot-quality-gate`) interposes between the row read
 * and the candidate build: rows with unpublishable coordinates are rejected
 * and same-episode duplicates within the dedupe radius merge into their
 * representative, so a point id can disappear from the export while rows of
 * OTHER kinds still reference it — a point-scoped provenance record, or a
 * media asset keyed by the dropped point. An exported reference to an
 * unexported entity is dangling the moment the snapshot activates: the
 * provenance names a spot no reader can resolve, and the media row points at
 * nothing.
 *
 * The fix is structural and sits on the single export data path: the
 * point-scoped provenance rows and the media rows are pruned to the point
 * ids the gate KEPT, so the candidate can never carry a reference the gate
 * deleted. Work-scoped provenance is untouched — a dropped point never
 * removes its work. The pruning is unconditional of release mode: a dangling
 * reference is wrong in every snapshot, not only the launch fill's.
 */

/** The row shapes the pruning reads; the export's own projections already carry these keys. */
export interface PointScopedProvenanceRow {
  readonly scope: string | null;
  readonly entityId: string | null;
}

export interface MediaAssetRow {
  readonly pointId: string | null;
}

/**
 * Keep exactly the provenance rows the surviving point ids still warrant:
 * every row whose scope is not `point` passes through (work-scope rows name
 * works, not spots), and a point-scope row survives only while its entity id
 * is one of the kept points.
 */
export function pruneProvenanceToPoints<T extends PointScopedProvenanceRow>(
  rows: readonly T[],
  keptPointIds: ReadonlySet<string>,
): readonly T[] {
  return rows.filter((row) => row.scope !== "point" || (row.entityId !== null && keptPointIds.has(row.entityId)));
}

/** Keep exactly the media rows whose point the export still carries. */
export function pruneMediaToPoints<T extends MediaAssetRow>(
  rows: readonly T[],
  keptPointIds: ReadonlySet<string>,
): readonly T[] {
  return rows.filter((row) => row.pointId !== null && keptPointIds.has(row.pointId));
}
