import type pg from "pg";
import { expect } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import type { IngestResult } from "../src/ingest/ingest-bangumi";
import { catalogIngestBangumi } from "../src/ingest/ingest-bangumi";
import { Budget } from "../src/ingest/budgets";
import type { RunWorkOutcome } from "../src/ingest/daily-run";
import { ingestRunWork } from "../src/ingest/run-ingest";
import { saveRawAnitabi, saveRawBangumi } from "../src/ingest/raw-store";
import type { AnitabiPoint, FetchLike } from "../src/ingest/sources";
import { stubEgressSigningKey } from "./egress-stub";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";

export const SHARED = "shared-point";
export const OWNER_WORK = "460001";
export const CLAIMANT_WORK = "460002";

export interface PointSnapshot {
  id: string;
  bangumi_id: string | null;
  name: string;
  image: string | null;
  origin: string | null;
  origin_url: string | null;
  location: string;
}

export interface ProvenanceSnapshot {
  scope: string;
  entity_id: string;
  work_id: string | null;
  source: string;
  license: string | null;
}

export interface CatalogCounts {
  bangumi: number;
  points: number;
  aliases: number;
  provenance: number;
}

export interface OwnerRows {
  point: PointSnapshot | undefined;
  provenance: ProvenanceSnapshot[];
  aliases: Record<string, unknown>[];
}

/** A raw Anitabi point carrying every field the owner assertions compare. */
export function rawPoint(
  id: string, name: string, latitude: number, longitude: number, image: string, origin: string, originUrl: string,
): Record<string, unknown> {
  return { id, name, geo: [latitude, longitude], image, origin, originURL: originUrl };
}

export const OWNER_POINT = rawPoint(
  SHARED, "Owner spot", 35.1, 139.1, "https://img/owner.jpg", "Owner origin", "https://owner.example",
);
export const CLAIMANT_POINT = rawPoint(
  SHARED, "Claimant spot", 36.2, 140.2, "https://img/claimant.jpg", "Claimant origin", "https://claimant.example",
);

/** Seed one work's raw zone with the subject title and points payload. */
export async function seedWork(
  query: CatalogPrisma, workId: string, title: string, points: unknown[],
): Promise<void> {
  await saveRawBangumi(query, workId, { name: title });
  await saveRawAnitabi(query, workId, points);
}

export async function pointSnapshot(pool: pg.Pool, id: string): Promise<PointSnapshot | undefined> {
  const { rows } = await pool.query<PointSnapshot>(
    "SELECT id, bangumi_id, name, image, origin, origin_url, ST_AsText(location) AS location FROM points WHERE id = $1",
    [id],
  );
  return rows[0];
}

export async function provenanceOf(pool: pg.Pool, workId: string): Promise<ProvenanceSnapshot[]> {
  const { rows } = await pool.query<ProvenanceSnapshot>(
    "SELECT scope, entity_id, work_id, source, license FROM catalog_provenance WHERE work_id = $1 ORDER BY scope, entity_id",
    [workId],
  );
  return rows;
}

export async function aliasesOf(pool: pg.Pool, workId: string): Promise<Record<string, unknown>[]> {
  const { rows } = await pool.query<Record<string, unknown>>(
    "SELECT bangumi_id, alias, alias_normalized, source, priority FROM aliases WHERE bangumi_id = $1 ORDER BY alias",
    [workId],
  );
  return rows;
}

export async function countRows(pool: pg.Pool, table: string, column: string, value: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM ${table} WHERE ${column} = $1`, [value],
  );
  return rows[0]?.n ?? 0;
}

export async function evidenceCounts(
  pool: pg.Pool, workId: string,
): Promise<{ rawBangumi: number; rawAnitabi: number; history: number }> {
  return {
    rawBangumi: await countRows(pool, "raw_bangumi", "work_id", workId),
    rawAnitabi: await countRows(pool, "raw_anitabi", "work_id", workId),
    history: await countRows(pool, "raw_payload_history", "work_id", workId),
  };
}

export async function catalogCounts(pool: pg.Pool, workId: string): Promise<CatalogCounts> {
  return {
    bangumi: await countRows(pool, "bangumi", "id", workId),
    points: await countRows(pool, "points", "bangumi_id", workId),
    aliases: await countRows(pool, "aliases", "bangumi_id", workId),
    provenance: await countRows(pool, "catalog_provenance", "work_id", workId),
  };
}

export async function ownerRows(pool: pg.Pool): Promise<OwnerRows> {
  return {
    point: await pointSnapshot(pool, SHARED),
    provenance: await provenanceOf(pool, OWNER_WORK),
    aliases: await aliasesOf(pool, OWNER_WORK),
  };
}

/** Assert the claimant left no catalog rows and the owner's rows are untouched. */
export async function assertOwnerIntact(pool: pg.Pool, before: OwnerRows): Promise<void> {
  expect(await pointSnapshot(pool, SHARED)).toEqual(before.point);
  expect(await provenanceOf(pool, OWNER_WORK)).toEqual(before.provenance);
  expect(await aliasesOf(pool, OWNER_WORK)).toEqual(before.aliases);
  expect(await catalogCounts(pool, CLAIMANT_WORK)).toEqual({ bangumi: 0, points: 0, aliases: 0, provenance: 0 });
}

/** The upstream fetch a normal ingest uses: a Bangumi subject and relayed Anitabi points. */
export function ingestFetch(title: string, points: unknown[]): FetchLike {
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

/** Ingest one work through the daily-run per-work path with a stubbed upstream. */
export function dailyIngest(
  query: CatalogPrisma, workId: string, listed: readonly AnitabiPoint[], runId = "daily-owner-guard",
): Promise<RunWorkOutcome> {
  stubFetch((url) => (url.includes("/v0/subjects/")
    ? jsonResponse({ name: `work ${workId}` })
    : relayedResponse(listed)));
  const budget = new Budget({ workLimit: 5, requestLimit: 10 });
  return ingestRunWork(query, workId, runId, budget, { egressSigningKey: stubEgressSigningKey() });
}

/** Ingest one work through the normal claim-based ingest path with a stubbed upstream. */
export function normalIngest(
  query: CatalogPrisma, workId: string, title: string, listed: unknown[],
): Promise<IngestResult> {
  const ingest = catalogIngestBangumi(query, stubEgressSigningKey());
  return ingest.ingest(workId, { fetchImpl: ingestFetch(title, listed) });
}

/** Why a daily-run work failed its pipeline, or an empty string when it did not. */
export function pipelineReason(outcome: RunWorkOutcome): string {
  return outcome.outcome === "pipelineFailed" ? outcome.reason : "";
}
