import { expect, it } from "vitest";
import type { ImportCandidate, ImportKind } from "../src/import/import-snapshot";
import { validSnapshotRows } from "../src/import/snapshot-validation";

const timestamp = "2024-02-29T12:45:03.123456Z";
const work = { id: "w", title: "Title", epsCount: 12, rating: 8.2, updatedAt: timestamp };
const point = { id: "p", name: "Station", bangumiId: "w", latitude: 35, longitude: 139, episode: 3 };
const alias = { bangumiId: "w", alias: "Title", aliasNormalized: "title", source: "bangumi", priority: 0 };
const series = { fromBangumiId: "w", toBangumiId: "w", relation: "related" };
const media = { pointId: "p", tombstoned: false, r2Key: null };
const source = { scope: "work", entityId: "w", workId: "w", source: "bangumi", capturedAt: timestamp };
const spotSource = { ...source, scope: "point", entityId: "p", source: "anitabi", fieldMap: { name: "anitabi" } };

function candidate(overrides: Partial<Record<ImportKind, unknown[]>> = {}): ImportCandidate {
  const rows = {
    works: [work], points: [point], aliases: [alias], series: [series],
    media: [media], provenance: [source, spotSource], ...overrides,
  };
  const kinds: ImportKind[] = ["works", "points", "aliases", "series", "media", "provenance"];
  const objects = kinds.map((kind) => ({ kind, rows: rows[kind], hash: "h", key: kind, sizeBytes: 1 }));
  return { snapshotId: "snap-id", createdAt: timestamp, sourceRunId: "daily-2024-02-29", objects };
}

it("accepts all six row families and preserves optional and nullable fields", () => {
  expect(validSnapshotRows(candidate())).toBe(true);
  const nullable = { ...work, titleCn: "标题", epsCount: null, rating: null, updatedAt: null };
  expect(validSnapshotRows(candidate({ works: [nullable], provenance: [source, { ...spotSource, fieldMap: null }] }))).toBe(true);
});

it.each<Partial<Record<ImportKind, unknown[]>>>([
  { works: [null] }, { works: [[]] }, { works: [1] },
  { works: [{ ...work, title: "  " }] }, { works: [{ ...work, titleCn: 5 }] },
  { works: [{ ...work, extra: "ignored" }] }, { works: [{ ...work, updatedAt: "2024-02-30T00:00:00Z" }] },
  { works: [{ ...work, epsCount: 2 ** 31 }] }, { works: [{ ...work, pointsCount: -(2 ** 31) - 1 }] },
  { works: [{ ...work, rating: Infinity }] }, { works: [{ ...work, rating: NaN }] },
  { points: [{ ...point, episode: 0.5 }] }, { points: [{ ...point, longitude: Infinity }] },
  { points: [{ ...point, latitude: "35" }] }, { points: [{ ...point, city: {} }] },
  { points: [{ ...point, originUrl: false }] }, { points: [{ ...point, timeSeconds: "0" }] },
  { aliases: [{ ...alias, priority: null }] }, { aliases: [{ ...alias, aliasNormalized: "" }] },
  { series: [{ ...series, relation: " " }] }, { series: [{ ...series, extra: null }] },
  { media: [{ ...media, tombstoned: 0 }] }, { media: [{ ...media, contentHash: 1 }] },
  { provenance: [source, { ...spotSource, scope: "unknown" }] },
  { provenance: [source, { ...spotSource, capturedAt: "invalid" }] },
  { provenance: [source, { ...spotSource, fieldMap: [] }] },
  { provenance: [source, { ...spotSource, fieldMap: { name: 0 } }] },
  { provenance: [source, { ...spotSource, attribution: 4 }] },
])("refuses malformed rows with otherwise intact references %j", (overrides) => {
  expect(validSnapshotRows(candidate(overrides))).toBe(false);
});

it("refuses a missing optional bundle even when no rows refer to it", () => {
  const data = candidate({ aliases: [] });
  expect(validSnapshotRows(data)).toBe(true);
  expect(validSnapshotRows({ ...data, objects: data.objects.filter(({ kind }) => kind !== "aliases") })).toBe(false);
});

it("rejects empty points even when every remaining reference is complete", () => {
  const data = candidate({ points: [], media: [], provenance: [source] });
  expect(validSnapshotRows(data)).toBe(false);
});

it("requires plain records even for valid-looking fields", () => {
  class ForeignWork {
    readonly id = "w";
    readonly title = "Title";
  }
  expect(validSnapshotRows(candidate({ works: [new ForeignWork()] }))).toBe(false);
});
