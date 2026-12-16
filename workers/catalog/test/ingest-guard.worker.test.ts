import { describe, expect, it } from "vitest";
import { JobStore } from "../src/ingest/jobs";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { recordingCatalogPrisma, rejectingAtCall } from "./fakes/plan-inspection";
import { claimOn } from "./fixtures/job-claim";

/** A seam whose guard read answers `rows`; every statement is a plan. */
function dbWithRows(rows: object[]) {
  return fakeCatalogPrisma(rows);
}

describe("JobStore persisted ingest guard", () => {
  it("is ready when there is no job on record", async () => {
    await expect(new JobStore(dbWithRows([])).guard("115908")).resolves.toBe("ready");
  });

  it("recognizes a live not-found marker as genuinely empty", async () => {
    const store = new JobStore(dbWithRows([
      { status: "failed", error_code: "not_found", running_live: false, cache_live: true },
    ]));
    await expect(store.guard("115908")).resolves.toBe("empty");
  });

  it("recognizes an ordinary live failure as recently attempted", async () => {
    const store = new JobStore(dbWithRows([
      { status: "failed", error_code: "ingest_error", running_live: false, cache_live: true },
    ]));
    await expect(store.guard("115908")).resolves.toBe("recently_attempted");
  });

  it("recognizes a live running claim and releases a stale one", async () => {
    const live = new JobStore(dbWithRows([
      { status: "running", error_code: null, running_live: true, cache_live: false },
    ]));
    const stale = new JobStore(dbWithRows([
      { status: "running", error_code: null, running_live: false, cache_live: false },
    ]));
    await expect(live.guard("115908")).resolves.toBe("in_progress");
    await expect(stale.guard("115908")).resolves.toBe("ready");
  });

  it("fences completion and failure updates to the claim's own stamp", async () => {
    const seam = recordingCatalogPrisma();
    const store = new JobStore(seam.query);
    const claim = claimOn("115908");

    await store.markDone(claim);
    await store.markFailed(claim, { errorCode: "ingest_error", ttlSeconds: 3600 });

    expect(seam.statements()).toBe(2);
    expect(seam.params().filter((value) => value === claim.startedAt)).toHaveLength(2);
  });
});

describe("JobStore.acquire", () => {
  const claim = claimOn("115908");
  const row = { work_id: claim.workId, started_at: claim.startedAt };
  const running = {
    status: { kind: "param-ref", value: "running" },
    started_at: { parts: [expect.stringContaining("now()"), { kind: "param-ref", value: 0 }, ")"] },
  };

  it("reclaims an existing job with the database timestamp and stops after the update", async () => {
    const seam = recordingCatalogPrisma([row]);
    await expect(new JobStore(seam.query).acquire(claim.workId)).resolves.toEqual(claim);
    expect(seam.plans()).toMatchObject([{ ast: { kind: "update", table: { name: "ingest_jobs" }, set: running } }]);
    expect(seam.params()).toContain(claim.workId);
  });

  it("inserts a running job with the database timestamp when the update finds no row", async () => {
    const seam = recordingCatalogPrisma([], [row]);
    await expect(new JobStore(seam.query).acquire(claim.workId)).resolves.toEqual(claim);
    expect(seam.plans()).toMatchObject([
      { ast: { kind: "update", table: { name: "ingest_jobs" }, set: running } },
      { ast: { kind: "insert", table: { name: "ingest_jobs" }, rows: [{ work_id: { value: claim.workId }, ...running }] } },
    ]);
  });

  it("returns no claim when the insert loses the unique key to another caller", async () => {
    const trace: string[] = [];
    const error = Object.assign(new Error("duplicate work_id"), { sqlState: "23505" });
    const store = new JobStore({ ...fakeCatalogPrisma(), executor: rejectingAtCall(2, error, {}, trace) });
    await expect(store.acquire(claim.workId)).resolves.toBeNull();
    expect(trace).toEqual(["update ingest_jobs", "insert ingest_jobs"]);
  });

  it("propagates other insert failures unchanged", async () => {
    const error = Object.assign(new Error("foreign key violation"), { sqlState: "23503" });
    const store = new JobStore({ ...fakeCatalogPrisma(), executor: rejectingAtCall(2, error, {}, []) });
    await expect(store.acquire(claim.workId)).rejects.toBe(error);
  });

  it("returns no claim when the insert returns no row", async () => {
    await expect(new JobStore(fakeCatalogPrisma([], [])).acquire(claim.workId)).resolves.toBeNull();
  });

  it("refuses a returned row without a timestamp for fencing", async () => {
    const store = new JobStore(fakeCatalogPrisma([{ ...row, started_at: null }]));
    await expect(store.acquire(claim.workId)).resolves.toBeNull();
  });
});
