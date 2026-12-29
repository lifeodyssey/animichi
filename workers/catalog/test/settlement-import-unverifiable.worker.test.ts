/**
 * The unverifiable committed import drops NO settlement at all
 * (`src/settlement/import-settlement.ts`): a transient manifest read failure
 * or a production pointer that moved between the import and the verification
 * read must never fabricate a `failures: 1` line for a successful import —
 * the emission drops cleanly. The genuine invalid import's failure
 * settlement is the one line this file keeps pinned as the positive control.
 */
import { expect, it } from "vitest";
import { emitImportSettlement } from "../src/settlement/import-settlement";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";
import type { SnapshotManifest } from "../src/publish/manifest";

function manifestFor(snapshotId: string): SnapshotManifest {
  return {
    schemaVersion: "1", snapshotId, sourceRunId: "daily-2026-12-29", createdAt: "2026-12-29T00:00:00Z",
    objects: [], counts: { works: 1, points: 1, provenance: 1, aliases: 0, series: 0, media: 0 },
    compatibility: { min: "1", max: "1" },
  };
}

function staging(lines: string[]): { environment: "staging"; sink: (line: string) => void } {
  return { environment: "staging", sink: (line) => { lines.push(line); } };
}

const IMPORTED = { status: "imported" as const, snapshotId: "snap-daily-2026-12-29-aa" };
const AT_IMPORT = () => Date.UTC(2026, 11, 29, 3, 0, 0);

it("a committed import whose manifest read throws emits zero lines — never a fabricated failure", async () => {
  const query = fakeCatalogPrisma([]);
  const source = {
    currentManifest: () => Promise.reject(new Error("object store timeout")),
    readObject: () => Promise.resolve(null),
  };
  const lines: string[] = [];
  await emitImportSettlement(query, staging(lines), source, IMPORTED, 500, AT_IMPORT);
  expect(lines).toEqual([]);
});

it("a committed import the source no longer agrees with — the pointer moved — emits zero lines", async () => {
  const query = fakeCatalogPrisma([]);
  const source = {
    currentManifest: () => Promise.resolve(manifestFor("snap-daily-2026-12-29-NEWER")),
    readObject: () => Promise.resolve(null),
  };
  const lines: string[] = [];
  await emitImportSettlement(query, staging(lines), source, IMPORTED, 500, AT_IMPORT);
  expect(lines).toEqual([]);
});

it("a genuinely invalid import still settles as one failure with zero counts — the positive control", async () => {
  const query = fakeCatalogPrisma([]);
  const source = {
    currentManifest: () => Promise.resolve(null),
    readObject: () => Promise.resolve(null),
  };
  const lines: string[] = [];
  await emitImportSettlement(query, staging(lines), source, { status: "invalid", reason: "drift" }, 500, AT_IMPORT);
  expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toEqual([
    expect.objectContaining({
      kind: "import", imported: false, activated: false, failures: 1,
      committedWorks: 0, points: 0, provenance: 0,
      snapshotWorks: null, snapshotPoints: null, snapshotProvenance: null,
    }),
  ]);
});

it("a committed import the source verifies still settles its real counts — the emission path itself is whole", async () => {
  const query = fakeCatalogPrisma(
    [{ id: "w1" }],
    [{ id: "p1" }],
    [{ id: "v1" }, { id: "v2" }],
  );
  const source = {
    currentManifest: () => Promise.resolve(manifestFor(IMPORTED.snapshotId)),
    readObject: () => Promise.resolve(null),
  };
  const lines: string[] = [];
  await emitImportSettlement(query, staging(lines), source, IMPORTED, 500, AT_IMPORT);
  expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toEqual([
    expect.objectContaining({
      imported: true, activated: true, failures: 0,
      committedWorks: 1, points: 1, provenance: 2,
      snapshotWorks: 1, snapshotPoints: 1, snapshotProvenance: 2,
      snapshotId: IMPORTED.snapshotId, sourceRunId: "daily-2026-12-29",
    }),
  ]);
});
