import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { enrichWork } from "../src/enrich/enrich";
import { catalogIngestBangumi } from "../src/ingest/ingest-bangumi";
import { Budget } from "../src/ingest/budgets";
import type { RunWorkOutcome } from "../src/ingest/daily-run";
import { ingestRunWork } from "../src/ingest/run-ingest";
import { saveRawAnitabi, saveRawBangumi } from "../src/ingest/raw-store";
import type { FetchLike } from "../src/ingest/sources";
import { enrichedRows, type EnrichedRows } from "./enriched-rows";
import { stubEgressSigningKey } from "./egress-stub";
import {
  databaseDescribe,
  openPlanePrisma,
  openPlaneSeams,
  truncateCatalogPool,
  type PlanePrisma,
  type PlaneSeams,
} from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";

/**
 * SUT: point ownership across two works against the committed Prisma chain's
 * schema. A point id belongs to the work that first published it: a second
 * work claiming the same complete id is refused inside enrich's transaction,
 * its whole work is rolled back, and the owner's point, provenance and aliases
 * stay as they were. Raw payloads and history written before enrich stay as
 * evidence, and the failed work records no completion marker.
 */

const SHARED = "shared-point";
const OWNER_WORK = "460001";
const CLAIMANT_WORK = "460002";

let pool: pg.Pool;
let seams: PlaneSeams;
let second: PlanePrisma;

interface PointSnapshot {
  id: string;
  bangumi_id: string | null;
  name: string;
  image: string | null;
  origin: string | null;
  origin_url: string | null;
  location: string;
}

interface ProvenanceSnapshot {
  scope: string;
  entity_id: string;
  work_id: string | null;
  source: string;
  license: string | null;
}

beforeAll(async () => {
  seams = await openPlaneSeams();
  second = await openPlanePrisma();
  pool = seams.pool;
}, 120_000);

afterAll(async () => {
  await second.dispose();
  await seams.dispose();
});

beforeEach(async () => {
  await truncateCatalogPool(pool);
});

/** Seed one work's raw zone with the subject title and points payload. */
async function seedWork(workId: string, title: string, points: unknown[]): Promise<void> {
  await saveRawBangumi(seams.query, workId, { name: title });
  await saveRawAnitabi(seams.query, workId, points);
}

/** A raw Anitabi point carrying every field the owner assertions compare. */
function rawPoint(
  id: string, name: string, latitude: number, longitude: number, image: string, origin: string, originUrl: string,
): Record<string, unknown> {
  return { id, name, geo: [latitude, longitude], image, origin, originURL: originUrl };
}

/** The owner's point: one raw point with distinctive image/origin values. */
const OWNER_POINT = rawPoint(SHARED, "Owner spot", 35.1, 139.1, "https://img/owner.jpg", "Owner origin", "https://owner.example");
/** The claimant's point under the same complete id. */
const CLAIMANT_POINT = rawPoint(SHARED, "Claimant spot", 36.2, 140.2, "https://img/claimant.jpg", "Claimant origin", "https://claimant.example");

async function pointSnapshot(id: string): Promise<PointSnapshot | undefined> {
  const { rows } = await pool.query<PointSnapshot>(
    "SELECT id, bangumi_id, name, image, origin, origin_url, ST_AsText(location) AS location FROM points WHERE id = $1",
    [id],
  );
  return rows[0];
}

async function provenanceOf(workId: string): Promise<ProvenanceSnapshot[]> {
  const { rows } = await pool.query<ProvenanceSnapshot>(
    "SELECT scope, entity_id, work_id, source, license FROM catalog_provenance WHERE work_id = $1 ORDER BY scope, entity_id",
    [workId],
  );
  return rows;
}

async function aliasesOf(workId: string): Promise<Record<string, unknown>[]> {
  const { rows } = await pool.query<Record<string, unknown>>(
    "SELECT bangumi_id, alias, alias_normalized, source, priority FROM aliases WHERE bangumi_id = $1 ORDER BY alias",
    [workId],
  );
  return rows;
}

async function countRows(table: string, column: string, value: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM ${table} WHERE ${column} = $1`, [value],
  );
  return rows[0]?.n ?? 0;
}

async function evidenceCounts(workId: string): Promise<{ rawBangumi: number; rawAnitabi: number; history: number }> {
  return {
    rawBangumi: await countRows("raw_bangumi", "work_id", workId),
    rawAnitabi: await countRows("raw_anitabi", "work_id", workId),
    history: await countRows("raw_payload_history", "work_id", workId),
  };
}

/** The owner's rows, read once before the claimant runs. */
async function ownerRows(): Promise<{ point: PointSnapshot | undefined; provenance: ProvenanceSnapshot[]; aliases: Record<string, unknown>[] }> {
  return { point: await pointSnapshot(SHARED), provenance: await provenanceOf(OWNER_WORK), aliases: await aliasesOf(OWNER_WORK) };
}

/** Assert the claimant left no catalog rows and the owner's rows are untouched. */
async function assertOwnerIntact(before: Awaited<ReturnType<typeof ownerRows>>): Promise<void> {
  expect(await pointSnapshot(SHARED)).toEqual(before.point);
  expect(await provenanceOf(OWNER_WORK)).toEqual(before.provenance);
  expect(await aliasesOf(OWNER_WORK)).toEqual(before.aliases);
  expect(await countRows("bangumi", "id", CLAIMANT_WORK)).toBe(0);
  expect(await countRows("aliases", "bangumi_id", CLAIMANT_WORK)).toBe(0);
  expect(await provenanceOf(CLAIMANT_WORK)).toEqual([]);
  expect(await countRows("points", "bangumi_id", CLAIMANT_WORK)).toBe(0);
}

/** The upstream fetch a normal ingest uses: a Bangumi subject and relayed Anitabi points. */
function ingestFetch(title: string, points: unknown[]): FetchLike {
  return (url) => Promise.resolve(
    url.includes("/v0/subjects/")
      ? { ok: true, status: 200, json: () => Promise.resolve({ name: title }) }
      : {
        ok: true, status: 200,
        headers: { get: (name: string) => (name === "x-egress-response" ? "relayed-upstream" : null) },
        json: () => Promise.resolve(points),
      },
  );
}

databaseDescribe("point ownership under a second work claiming the same complete point id", () => {
  it("rejects the claimant and rolls its whole work back, leaving the owner's point, provenance and aliases untouched", async () => {
    await seedWork(OWNER_WORK, "Owner Work", [OWNER_POINT]);
    await expect(enrichWork(seams.query, OWNER_WORK)).resolves.toEqual({ pointCount: 1 });
    const before = await ownerRows();

    await seedWork(CLAIMANT_WORK, "Claimant Work", [CLAIMANT_POINT]);
    const conflict = await enrichWork(seams.query, CLAIMANT_WORK).then(
      () => null,
      (error: unknown) => error,
    );

    expect(conflict).toBeInstanceOf(Error);
    expect((conflict as Error).message).toMatch(/ownership conflict/i);
    expect((conflict as Error).message).toContain(SHARED);
    await assertOwnerIntact(before);
  });

  it("normal ingest reports a failed job with no completion marker and keeps raw as evidence", async () => {
    await seedWork(OWNER_WORK, "Owner Work", [OWNER_POINT]);
    await enrichWork(seams.query, OWNER_WORK);
    const before = await ownerRows();

    const ingest = catalogIngestBangumi(seams.query, stubEgressSigningKey());
    const result = await ingest.ingest(CLAIMANT_WORK, { fetchImpl: ingestFetch("Claimant Work", [CLAIMANT_POINT]) });

    expect(result).toMatchObject({ status: "failed" });
    expect(result.status === "failed" ? result.reason : "").toMatch(/ownership conflict/i);
    const { rows: jobs } = await pool.query<{ status: string }>("SELECT status FROM ingest_jobs WHERE work_id = $1", [CLAIMANT_WORK]);
    expect(jobs).toEqual([{ status: "failed" }]);
    expect(await evidenceCounts(CLAIMANT_WORK)).toEqual({ rawBangumi: 1, rawAnitabi: 1, history: 0 });
    await assertOwnerIntact(before);
  });
});

databaseDescribe("point ownership when the claimant arrives through the daily run", () => {
  it("reports a pipeline failure, keeps raw/history, and leaves the owner intact", async () => {
    await seedWork(OWNER_WORK, "Owner Work", [OWNER_POINT]);
    await enrichWork(seams.query, OWNER_WORK);
    const before = await ownerRows();

    stubFetch((url) => (url.includes("/v0/subjects/")
      ? jsonResponse({ name: "Claimant Work" })
      : relayedResponse([CLAIMANT_POINT])));
    const outcome = await ingestRunWork(
      seams.query, CLAIMANT_WORK, "daily-owner-guard", new Budget({ workLimit: 5, requestLimit: 10 }),
      { egressSigningKey: stubEgressSigningKey() },
    );

    expect(outcome).toMatchObject({ outcome: "pipelineFailed", stage: "enrich" });
    expect(pipelineReason(outcome)).toMatch(/ownership conflict/i);
    expect(await evidenceCounts(CLAIMANT_WORK)).toEqual({ rawBangumi: 1, rawAnitabi: 1, history: 2 });
    await assertOwnerIntact(before);
  });
});

databaseDescribe("point ownership under concurrent claims on the same complete point id", () => {
  it("serializes them: the owner succeeds, the claimant rolls back", async () => {
    await seedWork(OWNER_WORK, "Owner Work", [OWNER_POINT]);
    await seedWork(CLAIMANT_WORK, "Claimant Work", [CLAIMANT_POINT]);
    await enrichWork(seams.query, OWNER_WORK);
    const before = await ownerRows();

    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM points WHERE id = $1 FOR UPDATE", [SHARED]);
      const settled = Promise.allSettled([enrichWork(seams.query, OWNER_WORK), enrichWork(second.query, CLAIMANT_WORK)]);
      await awaitLockWaiters(2);
      await holder.query("ROLLBACK");
      const results = await settled;

      expect(results[0]).toMatchObject({ status: "fulfilled", value: { pointCount: 1 } });
      expect(results[1].status).toBe("rejected");
      const rejection = results[1] as PromiseRejectedResult;
      expect(String(rejection.reason)).toMatch(/ownership conflict/i);
      await assertOwnerIntact(before);
    } finally {
      holder.release(true);
    }
  });

  it("re-runs the same owner idempotently, and same-owner updates keep the owner", async () => {
    await seedWork(OWNER_WORK, "Owner Work", [OWNER_POINT]);
    await enrichWork(seams.query, OWNER_WORK);
    const first: EnrichedRows = await enrichedRows(pool, OWNER_WORK);
    const firstProvenance = await provenanceOf(OWNER_WORK);

    await enrichWork(seams.query, OWNER_WORK);
    expect(await enrichedRows(pool, OWNER_WORK)).toEqual(first);
    expect(await provenanceOf(OWNER_WORK)).toEqual(firstProvenance);

    const changed = rawPoint(SHARED, "Owner spot updated", 35.1, 139.1, "https://img/owner-v2.jpg", "Owner origin", "https://owner.example");
    await saveRawAnitabi(seams.query, OWNER_WORK, [changed]);
    await expect(enrichWork(seams.query, OWNER_WORK)).resolves.toEqual({ pointCount: 1 });

    expect(await pointSnapshot(SHARED)).toMatchObject({
      id: SHARED, bangumi_id: OWNER_WORK, name: "Owner spot updated", image: "https://img/owner-v2.jpg",
    });
    expect((await provenanceOf(OWNER_WORK)).map((row) => [row.scope, row.entity_id, row.work_id])).toEqual([
      ["point", SHARED, OWNER_WORK],
      ["work", OWNER_WORK, OWNER_WORK],
    ]);
    expect(await countRows("points", "bangumi_id", OWNER_WORK)).toBe(1);
  });
});

/** How many sessions in this database are waiting on a lock. */
async function lockWaiters(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
  );
  return rows[0]?.n ?? 0;
}

async function awaitLockWaiters(count: number): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if ((await lockWaiters()) >= count) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`fewer than ${String(count)} sessions ever waited on the point lock`);
}

/** Why a work failed its pipeline, or an empty string when it did not. */
function pipelineReason(outcome: RunWorkOutcome): string {
  return outcome.outcome === "pipelineFailed" ? outcome.reason : "";
}

// Keep vitest's global stub cleanup honest for the daily-run fetch stub.
afterEach(() => {
  vi.unstubAllGlobals();
});
