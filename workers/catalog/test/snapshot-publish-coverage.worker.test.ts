/**
 * Publish validation, empty drift baseline, and rollback contention on the
 * worker path: every new publish branch is observable through its public result.
 */
import { describe, expect, it } from "vitest";
import type { CandidateExport } from "../src/publish/candidate-export";
import { writePointer } from "../src/publish/pointer";
import { publishSnapshot, rollbackToPrevious, validateExport, type PublishResult } from "../src/publish/snapshot";
import { MAX_POINTER_CAS_ATTEMPTS } from "../src/publish/snapshot-activation";
import type { ObjectStore } from "../src/publish/object-store";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

const VALID_OBJECT: CandidateExport["objects"][number] = {
  kind: "works",
  key: "snapshots/snap-a/data/works.json",
  body: new ArrayBuffer(0),
  hash: "a".repeat(64),
  sizeBytes: 2,
};

function candidate(overrides: Partial<CandidateExport> = {}): CandidateExport {
  return {
    objects: [VALID_OBJECT],
    counts: { works: 1, points: 0, aliases: 0, series: 0, provenance: 0, media: 0 },
    exportedTables: ["bangumi"],
    ...overrides,
  };
}

describe("validateExport rejections", () => {
  it("rejects a non-public table, an empty hash, and a zero byte size", async () => {
    await expect(validateExport(candidate({ exportedTables: ["bangumi", "users"] })))
      .resolves.toEqual({ valid: false, reason: "exported non-public table: users" });
    await expect(validateExport(candidate({ objects: [{ ...VALID_OBJECT, hash: "" }] })))
      .resolves.toEqual({ valid: false, reason: "candidate object missing hash or size" });
    await expect(validateExport(candidate({ objects: [{ ...VALID_OBJECT, sizeBytes: 0 }] })))
      .resolves.toEqual({ valid: false, reason: "candidate object missing hash or size" });
    await expect(validateExport(candidate())).resolves.toEqual({ valid: true });
  });
});

describe("published spot counts baseline", () => {
  it("uses an empty drift baseline when the current pointer names a snapshot without a points object", async () => {
    const { store } = inMemoryObjectStore();
    await writePointer(store, { current: "snap-missing-points", previous: null, gcBeforeMs: 0, recentTasks: [] });
    const query = fakeTableRows({ bangumi: [{ id: "w1" }] });

    const result = await publishSnapshot(
      { query, store },
      { sourceRunId: "daily-baseline", createdAt: "2026-08-14T00:00:00.000Z" },
    );

    expect(result.status).toBe("published");
    const snapshot = (result as Extract<PublishResult, { status: "published" }>).snapshot;
    expect(snapshot.sourceRunId).toBe("daily-baseline");
    expect(snapshot.counts).toMatchObject({ works: 1, points: 0 });
  });
});

describe("rollback pointer contention", () => {
  it("throws after every compare-and-set attempt loses the pointer race", async () => {
    const { store } = inMemoryObjectStore();
    await writePointer(store, { current: "snap-current", previous: "snap-prev", gcBeforeMs: 0, recentTasks: [] });
    let attempts = 0;
    const contestedStore: ObjectStore = {
      ...store,
      putIfMatch: () => {
        attempts += 1;
        return Promise.resolve(false);
      },
    };

    await expect(rollbackToPrevious({ query: fakeTableRows({}), store: contestedStore }))
      .rejects.toThrow(`rollbackToPrevious lost ${String(MAX_POINTER_CAS_ATTEMPTS)} pointer races`);
    expect(attempts).toBe(MAX_POINTER_CAS_ATTEMPTS);
  });
});
