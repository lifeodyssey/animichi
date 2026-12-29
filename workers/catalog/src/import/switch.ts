/**
 * Atomic staging Catalog switch for the snapshot import (issue #1016, AC4).
 *
 * The default ImportActivation deletes every row from the six public catalog
 * tables and inserts the validated candidate rows in ONE transaction on the
 * request's runtime — the repository's atomic unit since #1630, where the
 * neon-http batch used to be. An invalid import never reaches here (zero
 * activation), and a valid import atomically replaces staging's active Catalog.
 * The import-run marker is recorded in catalog_runs (reused table; no new
 * migration) inside that same transaction, so the whole switch is
 * all-or-nothing.
 *
 * Every statement is a builder plan. What the plans load is the snapshot's own
 * rows read as this plane's columns — `./snapshot-rows`, which owns that
 * pairing and the two places the exported shape and the table's differ.
 */
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { CatalogPrisma } from "../db/prisma";
import { atServerNow, generatedByTheDatabase, insertOrIgnore, upsert } from "../db/plans";
import { asJsonValue } from "../db/json";
import { SNAPSHOT_ROWS, TABLE_BY_KIND } from "./snapshot-rows";
import { type ImportCandidate, type ImportKind } from "./import-snapshot";

/** The atomic-switch seam the import orchestrator calls (AC4). */
export interface ImportActivation {
  switchCatalog(query: CatalogPrisma, candidate: ImportCandidate): Promise<"imported" | "stale">;
}

/** The production adapter: clear the public catalog and load the candidate in one transaction. */
export const neonImportActivation: ImportActivation = {
  switchCatalog: (query, candidate) => query.transaction(async (tx) => {
    const version = await advanceVersion(tx, candidate);
    if (version === "stale") return "stale";
    if (version === "new") await importTransaction(tx, candidate);
    return "imported";
  }),
};

// One row arbitrates concurrent switches. The source timestamp orders versions,
// never the UUID suffix or the time a staging worker finished downloading.
const IMPORT_HEAD = "snapshot-import-head";

async function advanceVersion(tx: CatalogPrisma, candidate: ImportCandidate): Promise<"new" | "same" | "stale"> {
  const runs = tx.builder.public.catalog_runs;
  const version = { started_at: candidate.createdAt, published_versions: asJsonValue({ snapshot: candidate.snapshotId }) };
  const first = runs.insert([{ run_id: IMPORT_HEAD, status: "complete", ...version }]).returning("run_id").build();
  if ((await tx.executor.query(insertOrIgnore(first))).length > 0) return "new";
  if (await alreadyImported(tx, candidate.snapshotId)) return "same";
  const update = runs.update(version).where((fields, op) => op.and(
    op.eq(fields.run_id, IMPORT_HEAD), op.lt(fields.started_at, candidate.createdAt),
  )).returning("run_id").build();
  if ((await tx.executor.query(update)).length > 0) return "new";
  // A concurrent importer may have committed this exact snapshot while we waited.
  return await alreadyImported(tx, candidate.snapshotId) ? "same" : "stale";
}

async function alreadyImported(tx: CatalogPrisma, snapshotId: string): Promise<boolean> {
  const read = tx.builder.public.catalog_runs.select("published_versions")
    .where((fields, op) => op.eq(fields.run_id, IMPORT_HEAD)).build();
  const [current] = await tx.executor.query(read);
  const value = current?.published_versions;
  return value !== null && typeof value === "object" && "snapshot" in value && value.snapshot === snapshotId;
}

/** Atomic replace: clear every public table, load the candidate, record the run. */
export async function importTransaction(
  query: CatalogPrisma, candidate: ImportCandidate,
): Promise<void> {
  await query.transaction(async (tx) => {
    for (const plan of switchPlans(tx, candidate)) await tx.executor.query(plan);
  });
}

/** Every switch statement in mandatory order: the record first, then per-kind pairs. */
function switchPlans(query: CatalogPrisma, candidate: ImportCandidate): SqlOrmPlan[] {
  // Delete children before parents, insert parents before children, so the
  // one-transaction FK-safe switch holds with real rows in staging (card 1049 —
  // the prior works-first delete order violated points_refs_bangumi on re-import).
  return [
    recordImportPlan(query, candidate),
    ...DELETE_ORDER.map((kind) => clearTable(query, kind)),
    ...loadPlans(query, candidate),
  ];
}

/** Delete order: child tables before the parents that reference them. */
const DELETE_ORDER: readonly ImportKind[] = [
  "media", "provenance", "series", "aliases", "points", "works",
];

/** Insert order: parent tables before the tables that reference them. */
const INSERT_ORDER: readonly ImportKind[] = [
  "works", "points", "aliases", "series", "provenance", "media",
];

/** One INSERT per kind the candidate actually carries rows for. */
function loadPlans(query: CatalogPrisma, candidate: ImportCandidate): SqlOrmPlan[] {
  const plans: SqlOrmPlan[] = [];
  for (const kind of INSERT_ORDER) {
    const object = candidate.objects.find((o) => o.kind === kind);
    if (object !== undefined && object.rows.length > 0) plans.push(loadTable(query, kind, object.rows));
  }
  return plans;
}

/** DELETE all rows from one public catalog table — no predicate is the point. */
function clearTable(query: CatalogPrisma, kind: ImportKind): SqlOrmPlan {
  return query.builder.public[TABLE_BY_KIND[kind]].delete().build();
}

/**
 * One INSERT per kind, each on its own named table. A table chosen at run time would make
 * the builder's INSERT the union of all six, whose row type since rc.20 is every table's
 * required columns at once; named, each insert checks the columns its own table requires.
 * `import-integration` still owns the round trip of the values themselves.
 */
const LOAD_BY_KIND = {
  works: (query, rows) => query.builder.public.bangumi.insert(SNAPSHOT_ROWS.works(rows)).build(),
  points: (query, rows) => generatedByTheDatabase(query.builder.public.points.insert(SNAPSHOT_ROWS.points(rows)).build(), "points"),
  aliases: (query, rows) => query.builder.public.aliases.insert(SNAPSHOT_ROWS.aliases(rows)).build(),
  series: (query, rows) => query.builder.public.series_edges.insert(SNAPSHOT_ROWS.series(rows)).build(),
  provenance: (query, rows) => query.builder.public.catalog_provenance.insert(SNAPSHOT_ROWS.provenance(rows)).build(),
  media: (query, rows) => query.builder.public.media_assets.insert(SNAPSHOT_ROWS.media(rows)).build(),
} as const satisfies Record<ImportKind, (query: CatalogPrisma, rows: readonly unknown[]) => SqlOrmPlan>;

/** INSERT a validated row set into the public catalog table its kind loads. */
function loadTable(query: CatalogPrisma, kind: ImportKind, rows: readonly unknown[]): SqlOrmPlan {
  return LOAD_BY_KIND[kind](query, rows);
}

/** INSERT (or re-mark) the staging import run so the environment has observable state. */
function recordImportPlan(query: CatalogPrisma, candidate: ImportCandidate): SqlOrmPlan {
  const insert = query.builder.public.catalog_runs
    .insert([{
      run_id: importRunId(candidate.snapshotId),
      status: "complete",
      source_outcomes: asJsonValue({ imports: [candidate.snapshotId] }),
      published_versions: asJsonValue({ snapshot: candidate.snapshotId }),
    }])
    .build();
  return upsert(atServerNow(insert, ["finished_at"]), {
    target: ["run_id"],
    update: ["status", "published_versions", "finished_at"],
  });
}

/** A stable, idempotent staging import run id derived from the snapshot id. */
export function importRunId(snapshotId: string): string {
  return "import-" + snapshotId;
}
