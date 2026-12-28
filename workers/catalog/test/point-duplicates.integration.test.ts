import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import {
  catalogCounts,
  dailyIngest,
  evidenceCounts,
  normalIngest,
  pipelineReason,
} from "./point-owner-fixtures";

/**
 * Duplicate point ids are rejected before coordinate/name filtering drops
 * anything, on both ingest paths: no catalog row is written, no completion
 * marker is recorded, and raw payloads plus daily-run history stay as
 * evidence.
 */

let pool: pg.Pool;
let seams: PlaneSeams;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
}, 120_000);

afterAll(async () => {
  await seams.dispose();
});

beforeEach(async () => {
  await truncateCatalogPool(pool);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function assertDailyRejected(workId: string, reason: RegExp): Promise<void> {
  const outcome = await dailyIngest(seams.query, workId, DUPLICATES[workId] ?? []);
  expect(outcome).toMatchObject({ outcome: "pipelineFailed", stage: "enrich" });
  expect(pipelineReason(outcome)).toMatch(reason);
  expect(await evidenceCounts(pool, workId)).toEqual({ rawBangumi: 1, rawAnitabi: 1, history: 2 });
  expect(await catalogCounts(pool, workId)).toEqual({ bangumi: 0, points: 0, aliases: 0, provenance: 0 });
}

const DUPLICATES: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
  "460041": [
    { id: "dup", name: "valid", geo: [35, 139] },
    { id: "dup", name: "missing geo" },
  ],
  "460042": [
    { id: " x ", name: "valid", geo: [35, 139] },
    { id: "x", name: "missing geo" },
  ],
  "460043": [
    { id: "ghost-dup", name: "one" },
    { id: " ghost-dup ", name: "two" },
  ],
};

databaseDescribe("duplicate normalized point ids on the daily-run path", () => {
  it("rejects a valid point paired with a missing-coord point of the same id", async () => {
    await assertDailyRejected("460041", /duplicate point id dup/i);
  });

  it("rejects whitespace-equivalent ids before coordinate filtering", async () => {
    await assertDailyRejected("460042", /duplicate point id x/i);
  });

  it("rejects duplicate ids among points that all lack coordinates", async () => {
    await assertDailyRejected("460043", /duplicate point id ghost-dup/i);
  });
});

databaseDescribe("duplicate normalized point ids on the normal ingest path", () => {
  it("fails the job without a completion marker and keeps raw as evidence", async () => {
    const result = await normalIngest(seams.query, "460044", "Dup Work", [
      { id: "dup", name: "valid", geo: [35, 139] },
      { id: " dup ", name: "missing geo" },
    ]);

    expect(result).toMatchObject({
      status: "failed", reason: "Duplicate point id dup: ambiguous point ownership",
    });
    const { rows: jobs } = await pool.query<{ status: string; error_code: string }>(
      "SELECT status, error_code FROM ingest_jobs WHERE work_id = $1", ["460044"],
    );
    expect(jobs).toEqual([{ status: "failed", error_code: "ingest_error" }]);
    expect(await evidenceCounts(pool, "460044")).toEqual({ rawBangumi: 1, rawAnitabi: 1, history: 0 });
    expect(await catalogCounts(pool, "460044")).toEqual({ bangumi: 0, points: 0, aliases: 0, provenance: 0 });
  });
});
