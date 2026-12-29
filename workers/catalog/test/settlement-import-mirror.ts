/**
 * The staging-side half of the shadow-parity differential: read the snapshot
 * a production pipeline just activated out of its object store, run the real
 * import pipeline against it, and emit the import settlement — exactly what
 * the staging deployment does against production's bucket, minus the service
 * binding. Shared by the daily and the launch differential suites, each of
 * which proves its own snapshot-scope fields are the numbers this mirror
 * reports back. Not a test file.
 */
import type { CatalogPrisma } from "../src/db/prisma";
import type { ObjectStore } from "../src/publish/object-store";
import type { SnapshotSource } from "../src/import/snapshot-source";
import { readPointer } from "../src/publish/pointer";
import { readManifest } from "../src/publish/snapshot-store";
import { runImportJob } from "../src/import/schedule";
import { emitImportSettlement } from "../src/settlement/import-settlement";

/** A SnapshotSource reading the same object store the publish wrote — the service binding's stand-in. */
export function storeSnapshotSource(store: ObjectStore): SnapshotSource {
  return {
    currentManifest: async () => {
      const pointer = await readPointer(store);
      if (pointer.current === null) return null;
      return readManifest(store, pointer.current).catch(() => null);
    },
    readObject: (key) => store.get(key),
  };
}

/**
 * Import the store's active snapshot into `query`'s catalog and emit the
 * import settlement for it, the way the staging daily import does. Returns
 * the emitted lines; the caller asserts the shadow-parity numbers on them.
 */
export async function emitMirroredImport(
  query: CatalogPrisma,
  store: ObjectStore,
  lines: string[],
): Promise<void> {
  const source = storeSnapshotSource(store);
  const result = await runImportJob(query, source);
  if (result.status !== "imported") throw new Error("mirror import refused: " + result.reason);
  await emitImportSettlement(query, { environment: "staging", sink: (line) => { lines.push(line); } },
    source, result, 1);
}
