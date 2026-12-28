import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { Budget } from "../src/ingest/budgets";
import type { RunWorkOutcome } from "../src/ingest/daily-run";
import { captureProvenance, ROWS_PER_STATEMENT, type ProvenanceRecord } from "../src/ingest/provenance";
import { ingestRunWork } from "../src/ingest/run-ingest";
import type { AnitabiPoint } from "../src/ingest/sources";
import { stubEgressSigningKey } from "./egress-stub";
import { databaseDescribe, planeDatabaseUrl, planePool, truncateCatalogPool } from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import { catalogCounts, countRows } from "./point-owner-fixtures";
import { openStatementCapture, type StatementCapture } from "./statement-capture";

/**
 * SUT: the daily run's provenance write (`captureProvenance` in
 * `src/ingest/provenance.ts`), reached through the per-work ingest
 * (`ingestRunWork`) and on its own, against the committed Prisma chain's schema.
 * A round trip is a statement the runtime sent to Postgres
 * (`statement-capture.ts`), counted per call.
 *
 * What these cases hold: a work's provenance is one statement however many
 * points it has; a point id the upstream lists twice is rejected before any
 * catalog write, leaving raw/history as evidence; when Postgres refuses one row,
 * none of that statement's rows is written and an earlier capture of the same
 * keys keeps its values; and a capture past the protocol's 65,535 bound values
 * is split into statements Postgres accepts.
 */

let capture: StatementCapture;

beforeAll(async () => {
  capture = await openStatementCapture(planeDatabaseUrl());
  await truncateCatalogPool(planePool());
}, 120_000);

afterAll(async () => {
  await capture.close();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** `count` points the parser accepts, with ids `<prefix>-0`, `<prefix>-1`, … */
function points(prefix: string, count: number): AnitabiPoint[] {
  return Array.from({ length: count }, (_, index) => ({ id: `${prefix}-${String(index)}`, name: "spot", lat: 35, lng: 135 }));
}

/** Ingest one work, as the daily run does, while its upstream lists `listed`. */
function ingest(workId: string, listed: readonly AnitabiPoint[]): Promise<RunWorkOutcome> {
  stubFetch((url) => (url.includes("/v0/subjects/") ? jsonResponse({ name: `work ${workId}` }) : relayedResponse(listed)));
  const budget = new Budget({ workLimit: 5, requestLimit: 10 });
  return ingestRunWork(capture.prisma, workId, "daily-provenance", budget, { egressSigningKey: stubEgressSigningKey() });
}

/** How many of the statements `step` sent wrote `catalog_provenance`. */
async function provenanceStatements(step: () => Promise<unknown>): Promise<number> {
  const before = capture.statements().length;
  await step();
  return capture.statements().slice(before).filter((sql) => sql.includes("catalog_provenance")).length;
}

/** Every recorded `[entity_id, license]` of a work, in entity order. */
async function recordedLicenses(workId: string): Promise<string[][]> {
  const { rows } = await planePool().query<{ entity_id: string; license: string | null }>(
    "SELECT entity_id, license FROM catalog_provenance WHERE work_id = $1 ORDER BY entity_id", [workId],
  );
  return rows.map((row) => [row.entity_id, row.license ?? ""]);
}

/** A point row of the work `workId`, carrying `license` so a test can tell captures apart. */
function pointRecord(workId: string, entityId: string, license: string): ProvenanceRecord {
  return {
    scope: "point", entityId, workId, source: "anitabi", upstreamId: entityId,
    attribution: "Anitabi", license, fieldMap: { name: "anitabi" },
  };
}

databaseDescribe("The provenance write of the daily run's per-work ingest", () => {
  it("writes a work's provenance in one statement, for one point as for forty", async () => {
    const one = await provenanceStatements(() => ingest("910001", points("one", 1)));
    const forty = await provenanceStatements(() => ingest("910040", points("forty", 40)));

    expect([one, forty]).toEqual([1, 1]);
    expect(await recordedLicenses("910040")).toHaveLength(41);
  });

  it("refuses a point the upstream lists twice, rolling the whole work back and keeping raw/history as evidence", async () => {
    const listed = [...points("twice", 2), ...points("twice", 1)];

    const outcome = await ingest("910002", listed);

    expect(outcome).toMatchObject({ outcome: "pipelineFailed", stage: "enrich" });
    expect(pipelineReason(outcome)).toMatch(/duplicate point id twice-0/i);
    expect(await recordedLicenses("910002")).toEqual([]);
    expect(await rawRows("910002")).toEqual({ rawBangumi: 1, rawAnitabi: 1, history: 2 });
  });
});

databaseDescribe("Provenance ownership across works", () => {
  it("keeps the original work_id and rolls the claiming work back, with raw/history left as evidence", async () => {
    await expect(ingest("920001", [{ id: "shared-prov", name: "Owner spot", lat: 35, lng: 139 }]))
      .resolves.toEqual({ outcome: "ingested" });

    const outcome = await ingest("920002", [{ id: "shared-prov", name: "Claimant spot", lat: 36, lng: 140 }]);

    expect(outcome).toMatchObject({ outcome: "pipelineFailed", stage: "enrich" });
    expect(pipelineReason(outcome)).toMatch(/ownership conflict/i);
    expect(pipelineReason(outcome)).toContain("shared-prov");
    const { rows: provenance } = await planePool().query<{ entity_id: string; work_id: string; license: string | null }>(
      "SELECT entity_id, work_id, license FROM catalog_provenance WHERE entity_id = $1 ORDER BY entity_id", ["shared-prov"],
    );
    expect(provenance).toHaveLength(1);
    expect(provenance[0]?.work_id).toBe("920001");
    expect(provenance[0]?.license).not.toBeNull();
    expect(await recordedLicenses("920002")).toEqual([]);
    const { rows: points } = await planePool().query<{ bangumi_id: string | null; name: string }>(
      "SELECT bangumi_id, name FROM points WHERE id = $1", ["shared-prov"],
    );
    expect(points).toEqual([{ bangumi_id: "920001", name: "Owner spot" }]);
    expect(await rawRows("920002")).toEqual({ rawBangumi: 1, rawAnitabi: 1, history: 2 });
  });

  it("re-captures the same owner idempotently and keeps work_id", async () => {
    await captureProvenance(capture.prisma, [pointRecord("same-owner", "same-owner-point", "earlier")]);
    await captureProvenance(capture.prisma, [pointRecord("same-owner", "same-owner-point", "later")]);

    const { rows } = await planePool().query<{ entity_id: string; work_id: string; license: string | null }>(
      "SELECT entity_id, work_id, license FROM catalog_provenance WHERE work_id = $1", ["same-owner"],
    );
    expect(rows).toEqual([{ entity_id: "same-owner-point", work_id: "same-owner", license: "later" }]);
  });
});

databaseDescribe("Provenance-only ownership", () => {
  it("keeps a provenance-only owner intact when another work submits a valid point with its id", async () => {
    await captureProvenance(capture.prisma, [{
      scope: "point", entityId: "prov-only-point", workId: "930001", source: "anitabi",
      upstreamId: "prov-only-point", attribution: "Original attribution", license: "original-license",
      fieldMap: { name: "anitabi", latitude: "anitabi" },
    }]);
    const before = await provenancePointRow("prov-only-point");
    expect(await countRows(planePool(), "points", "id", "prov-only-point")).toBe(0);

    const outcome = await ingest("930002", [{ id: "prov-only-point", name: "Claimant spot", lat: 35, lng: 139 }]);

    expect(outcome).toMatchObject({ outcome: "pipelineFailed", stage: "enrich" });
    expect(pipelineReason(outcome)).toMatch(/ownership conflict/i);
    expect(pipelineReason(outcome)).toContain("prov-only-point");
    expect(await provenancePointRow("prov-only-point")).toEqual(before);
    expect(await countRows(planePool(), "points", "id", "prov-only-point")).toBe(0);
    expect(await catalogCounts(planePool(), "930002")).toEqual({ bangumi: 0, points: 0, aliases: 0, provenance: 0 });
    expect(await rawRows("930002")).toEqual({ rawBangumi: 1, rawAnitabi: 1, history: 2 });
  });
});

/** The provenance row of one point id, every field compared. */
async function provenancePointRow(id: string): Promise<Record<string, unknown> | undefined> {
  const { rows } = await planePool().query<Record<string, unknown>>(
    "SELECT scope, entity_id, work_id, source, upstream_id, attribution, license, field_map, captured_at::text AS captured_at"
    + " FROM catalog_provenance WHERE scope = 'point' AND entity_id = $1", [id],
  );
  return rows[0];
}

/** The raw-zone and history evidence one work kept. */
async function rawRows(workId: string): Promise<{ rawBangumi: number; rawAnitabi: number; history: number }> {
  const count = async (table: string): Promise<number> => {
    const { rows } = await planePool().query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table} WHERE work_id = $1`, [workId]);
    return rows[0]?.n ?? 0;
  };
  return { rawBangumi: await count("raw_bangumi"), rawAnitabi: await count("raw_anitabi"), history: await count("raw_payload_history") };
}

/** Why a work failed its pipeline, or null when it did not. */
function pipelineReason(outcome: RunWorkOutcome): string {
  return outcome.outcome === "pipelineFailed" ? outcome.reason : "";
}

databaseDescribe("captureProvenance against what Postgres refuses", () => {
  it("writes none of a statement's rows when Postgres refuses one of them, and keeps an earlier capture", async () => {
    await captureProvenance(capture.prisma, [pointRecord("refused-w", "a", "earlier"), pointRecord("refused-w", "c", "earlier")]);

    const refused = captureProvenance(capture.prisma, [
      pointRecord("refused-w", "a", "later"), pointRecord("refused-w", "b\u0000", "later"), pointRecord("refused-w", "c", "later"),
    ]);

    await expect(refused).rejects.toMatchObject({ sqlState: "22021" });
    expect(await recordedLicenses("refused-w")).toEqual([["a", "earlier"], ["c", "earlier"]]);
  });

  it("splits a capture past the protocol's 65,535 bound values into statements Postgres accepts", async () => {
    const records = Array.from({ length: ROWS_PER_STATEMENT + 1 }, (_, index) => pointRecord("bulk-w", `bulk-${String(index)}`, "bulk"));

    expect(await provenanceStatements(() => captureProvenance(capture.prisma, records))).toBe(2);

    expect(await recordedLicenses("bulk-w")).toHaveLength(ROWS_PER_STATEMENT + 1);
  });
});
