/**
 * Legacy snapshot-id coexistence (issue #1012, Astra r1 test-quality).
 *
 * Real history already stored snapshots under ids that predate the
 * `snap-daily-…-<nonce>` scheme (bare date, `daily-<date>`,
 * `snap-daily-<date>`). This suite seeds those REAL historical key shapes —
 * actual data objects and a real manifest under the legacy prefix — and proves
 * a new publish keeps the legacy snapshot as previous, online GC retains it,
 * the reader can still read it, and rollback returns to it.
 */
import { describe, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { readPublicRows, candidateFromRows } from "../src/publish/candidate-export";
import { buildManifest, manifestJson } from "../src/publish/manifest";
import { publishSnapshot, readManifest, readCurrentSnapshot, rollbackToPrevious } from "../src/publish/snapshot";
import { gcSnapshots, GC_UNREFERENCED_GRACE_MS } from "../src/publish/snapshot-gc";
import { readPointer, POINTER_KEY } from "../src/publish/pointer";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { textToArrayBuffer } from "../src/publish/bytes";

/** The real historical snapshot-id shapes a live bucket may already contain. */
const LEGACY_SNAPSHOT_IDS = ["2026-08-14", "daily-2026-08-14", "snap-daily-2026-08-14"] as const;

/** Seed one legacy snapshot with its REAL historical key shape: 6 data objects, manifest, and a pre-fence raw JSON pointer. */
async function seedLegacy(store: ReturnType<typeof inMemoryObjectStore>["store"], legacyId: string): Promise<void> {
  const query: CatalogPrisma = fakeTableRows({ bangumi: [{ id: "w1", title: "Legacy Work" }] });
  const candidate = await candidateFromRows(await readPublicRows(query), `snapshots/${legacyId}/data`);
  for (const object of candidate.objects) {
    await store.put(object.key, { body: object.body, contentType: "application/json" });
  }
  const manifest = buildManifest(candidate, legacyId, "daily-legacy", "2026-08-14T00:00:00Z");
  await store.put(`snapshots/${legacyId}/manifest.json`, { body: textToArrayBuffer(manifestJson(manifest)), contentType: "application/json" });
  // Historical pointer JSON has only current/previous — no gcBeforeMs or recentTasks fields.
  const legacyPointer = JSON.stringify({ current: legacyId, previous: null });
  await store.put(POINTER_KEY, { body: textToArrayBuffer(legacyPointer), contentType: "application/json" });
}

describe("publishSnapshot alongside legacy snapshot ids", () => {
  it.each(LEGACY_SNAPSHOT_IDS)("keeps the legacy %s snapshot readable, retained, and rollback-able", async (legacyId) => {
    const { store } = inMemoryObjectStore();
    await seedLegacy(store, legacyId);
    expect(await readPointer(store)).toEqual({ current: legacyId, previous: null, gcBeforeMs: 0, recentTasks: [] });
    const query: CatalogPrisma = fakeTableRows({ bangumi: [{ id: "w2", title: "New Work" }] });

    const published = await publishSnapshot({ query, store }, { sourceRunId: "daily-2026-08-15", createdAt: "2026-08-15T00:00:00Z" });
    expect(published.status).toBe("published");
    if (published.status !== "published") throw new Error("test fixture publish did not activate");

    expect(await readPointer(store)).toMatchObject({ current: published.snapshot.snapshotId, previous: legacyId });
    expect(await readCurrentSnapshot({ query, store })).not.toBeNull();
    expect((await readManifest(store, legacyId))?.snapshotId).toBe(legacyId);

    const gc = await gcSnapshots(store, 2, GC_UNREFERENCED_GRACE_MS + Date.now());
    expect(gc.retained).toContain(legacyId);
    expect(gc.retained).toContain(published.snapshot.snapshotId);
    expect(await readManifest(store, legacyId)).not.toBeNull();

    const rolledBack = await rollbackToPrevious({ query, store });
    expect(rolledBack?.snapshotId).toBe(legacyId);
    expect(await readPointer(store)).toMatchObject({ current: legacyId, previous: published.snapshot.snapshotId });
  });
});
