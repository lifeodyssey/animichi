import { assert, describe, expect, it, vi } from "vitest";
import { importSnapshot, type ImportCandidate } from "../src/import/import-snapshot";
import { sanitizeSnapshotCandidate, SNAPSHOT_ROWS } from "../src/import/snapshot-rows";
import { exportCandidate } from "../src/publish/candidate-export";
import { buildManifest, type SnapshotManifest } from "../src/publish/manifest";
import { textToArrayBuffer } from "../src/publish/bytes";
import { fakeCatalogPrisma, fakeTableRows, unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { fakeSnapshotSource } from "./fakes/fake-snapshot-source";

const id = "snap-daily-2026-08-14";
const date = "2026-08-14T00:00:00Z";
const work = { id: "w1", title: "Lucky Star" };
const point = { id: "p1", bangumiId: "w1", name: "gate", latitude: 36.1, longitude: 139.6, originUrl: "javascript:alert(1)" };
const workSource = { scope: "work", entityId: "w1", workId: "w1", source: "bangumi", capturedAt: date };
const pointSource = { scope: "point", entityId: "p1", workId: "w1", source: "anitabi", capturedAt: date };

async function seed(overrides: Record<string, readonly unknown[]> = {}) {
  const query = fakeTableRows({
    bangumi: [work], points: [point], catalog_provenance: [workSource, pointSource],
    ...overrides,
  });
  const bundle = await exportCandidate(query, "snapshots/" + id + "/data");
  const manifest = buildManifest(bundle, id, "daily-2026-08-14", date);
  const f = fakeSnapshotSource();
  f.setManifest(manifest);
  for (const object of bundle.objects) f.objects().set(object.key, { body: object.body });
  return { ...f, manifest };
}

async function replaceBody(f: Awaited<ReturnType<typeof seed>>, kind: string, text: string) {
  const body = textToArrayBuffer(text);
  const digest = await crypto.subtle.digest("SHA-256", body);
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const objects = [...f.manifest.objects];
  const index = objects.findIndex((item) => item.kind === kind);
  const meta = objects[index];
  assert(meta);
  f.objects().set(meta.key, { body });
  objects[index] = { ...meta, hash, sizeBytes: body.byteLength };
  f.setManifest({ ...f.manifest, objects });
}

async function refused(f: ReturnType<typeof fakeSnapshotSource>["source"]) {
  // The real activator must never reach even the start of a transaction.
  const result = await importSnapshot(f, unreachableCatalogPrisma());
  expect(result.status).toBe("invalid");
}

describe("import validation before activation", () => {
  it.each(["works", "points", "aliases", "series", "provenance", "media"])("requires exactly one %s", async (kind) => {
    const f = await seed();
    const objects = f.manifest.objects.filter((item) => item.kind !== kind);
    f.setManifest({ ...f.manifest, objects });
    await refused(f.source);
    const [other] = objects;
    assert(other);
    f.setManifest({ ...f.manifest, objects: [...objects, other] });
    await refused(f.source);
    f.setManifest({ ...f.manifest, objects: [...f.manifest.objects, other] });
    await refused(f.source);
  });

  it.each([
    { schemaVersion: "2" }, { compatibility: { min: "0", max: "1" } },
    { sourceRunId: "daily-2026-02-30" }, { sourceRunId: "not-a-run" },
    { sourceRunId: "launch-2026-13-01-c" }, { sourceRunId: "launch-2026-08-14-a" },
    { createdAt: "yesterday" }, { snapshotId: "../raw" },
  ])("rejects invalid metadata %j", async (invalid) => {
    const f = await seed();
    f.setManifest({ ...f.manifest, ...invalid });
    await refused(f.source);
  });
});

describe("snapshot schema and references", () => {
  it.each<Record<string, readonly unknown[]>>([
    { bangumi: [] }, { points: [] }, { points: [{ ...point, name: null }] }, { points: [{ ...point, latitude: 200 }] },
    { bangumi: [work, work] }, { points: [point, point] }, { bangumi: [{ id: "w1" }] },
    { catalog_provenance: [] }, { catalog_provenance: [pointSource] }, { catalog_provenance: [workSource] },
    { catalog_provenance: [workSource, { ...pointSource, workId: "other" }] },
    { catalog_provenance: [workSource, pointSource, pointSource] },
    { catalog_provenance: [workSource, { ...pointSource, source: "" }] },
    { points: [{ ...point, bangumiId: "other" }] },
    { aliases: [{ bangumiId: "other", alias: "x", aliasNormalized: "x", source: "bangumi", priority: 0 }] },
    { series_edges: [{ fromBangumiId: "w1", toBangumiId: "other", relation: "sequel" }] },
    { series_edges: [{ fromBangumiId: "other", toBangumiId: "w1", relation: "sequel" }] },
    { media_assets: [{ pointId: "other", tombstoned: false }] },
  ])("rejects invalid rows even with correct hashes and counts %j", async (rows) => {
    await refused((await seed(rows)).source);
  });
});

describe("snapshot bytes", () => {
  it("rejects wrong size, digest, counts, missing bytes and a byte-only change", async () => {
    const f = await seed();
    const [first, ...rest] = f.manifest.objects;
    assert(first);
    for (const patch of [{ sizeBytes: 1 }, { hash: "0".repeat(64) }, { key: "raw/id" }, { kind: "sessions" }]) {
      f.setManifest({ ...f.manifest, objects: [{ ...first, ...patch }, ...rest] });
      await refused(f.source);
    }
    f.setManifest({ ...f.manifest, counts: { ...f.manifest.counts, works: 2 } });
    await refused(f.source);
    f.setManifest(f.manifest);
    f.objects().delete(first.key);
    await refused(f.source);
    f.objects().set(first.key, { body: textToArrayBuffer(" " + JSON.stringify([work])) });
    await refused(f.source);
    f.setManifest(null);
    await refused(f.source);
  });

  it.each(["{", "{}", "null"])("rejects a malformed empty bundle %s even with a matching digest", async (text) => {
    const f = await seed();
    await replaceBody(f, "media", text);
    await refused(f.source);
  });
});

describe("snapshot activation", () => {
  it("discards all bytes if the active snapshot changes after the final read", async () => {
    const f = await seed();
    const next: SnapshotManifest = { ...f.manifest, snapshotId: id + "-new" };
    f.source.currentManifest = vi.fn().mockResolvedValueOnce(f.manifest).mockResolvedValue(next);
    await refused(f.source);
  });

  it("rejects a malformed manifest received at the final check, even with the same ID", async () => {
    const f = await seed();
    f.source.currentManifest = vi.fn().mockResolvedValueOnce(f.manifest).mockResolvedValue({ snapshotId: id });
    await refused(f.source);
  });

  it("rejects a transport response without an object body", async () => {
    const f = await seed();
    f.source.readObject = vi.fn().mockResolvedValue({});
    await refused(f.source);
  });

  it("accepts a final launch batch and activates once with safe URLs", async () => {
    const f = await seed();
    f.manifest.sourceRunId = "launch-2026-08-14-c";
    await replaceBody(f, "points", JSON.stringify([point]));
    const switchCatalog = vi.fn((_query: unknown, _candidate: ImportCandidate) => Promise.resolve("imported" as const));
    const result = await importSnapshot(f.source, unreachableCatalogPrisma(), { switchCatalog });
    expect(result).toEqual({ status: "imported", snapshotId: id });
    expect(switchCatalog).toHaveBeenCalledTimes(1);
    expect(switchCatalog.mock.calls[0]?.[1].objects[1]?.rows).toEqual([{ ...point, originUrl: null }]);
  });

  it("writes a first version, recognizes a replay and refuses a stale version", async () => {
    const f = await seed();
    const row = { published_versions: { snapshot: id }, started_at: date };
    expect((await importSnapshot(f.source, fakeCatalogPrisma([{ run_id: "head" }]))).status).toBe("imported");
    expect((await importSnapshot(f.source, fakeCatalogPrisma([], [row]))).status).toBe("imported");
    const newer = { published_versions: { snapshot: "snap-new" }, started_at: "2026-08-15T00:00:00Z" };
    expect((await importSnapshot(f.source, fakeCatalogPrisma([], [newer], [], [newer]))).status).toBe("invalid");
    expect((await importSnapshot(f.source, fakeCatalogPrisma([], [{ published_versions: { snapshot: "snap-old" } }], [{ run_id: "head" }]))).status).toBe("imported");
  });

  it("treats the same version committed by a concurrent importer as a replay", async () => {
    const f = await seed();
    const older = { published_versions: { snapshot: "snap-old" } };
    const winner = { published_versions: { snapshot: id } };
    const query = fakeCatalogPrisma([], [older], [], [winner]);
    expect(await importSnapshot(f.source, query)).toEqual({ status: "imported", snapshotId: id });
  });
});

describe("snapshot sanitization", () => {
  it("preserves non-record rows, rows without originUrl, null originUrl, and valid https links", () => {
    const rows: unknown[] = [null, [], "raw", { id: "p0" }, { id: "p1", originUrl: null }, { id: "p2", originUrl: "https://example.invalid/ok" }];
    const sanitized = sanitizeSnapshotCandidate({
      snapshotId: "s", sourceRunId: "r", createdAt: "t",
      objects: [{ kind: "points", key: "data/points.json", hash: "h", sizeBytes: 1, rows }],
    });
    expect(sanitized.objects[0]?.rows).toEqual(rows);
  });

  it("cleans legacy origin_url in the snapshot point write mapper", () => {
    const [point] = SNAPSHOT_ROWS.points([{ id: "p1", bangumiId: "w1", name: "gate", latitude: 36.1, longitude: 139.6,
      originUrl: "javascript:alert(1)" }]);
    expect(point).toMatchObject({ id: "p1", bangumi_id: "w1", name: "gate", latitude: 36.1, longitude: 139.6, origin_url: null });
    expect(point).toHaveProperty("location");
  });
});
