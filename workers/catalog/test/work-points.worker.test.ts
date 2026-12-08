import { describe, expect, it } from "vitest";
import { pointsByBangumiId } from "../src/adapters/inbound/work-points";
import { PREVIEW, PUBLISHED, fakeDb } from "./work-points.fixtures";

describe("pointsByBangumiId tiered ingest", () => {
  it("parks an uncovered work and returns its preview without starting the pipeline", async () => {
    const { db, previews, parked } = fakeDb();

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [PREVIEW], partial: true });
    expect(previews).toEqual(["115908"]);
    expect(parked).toEqual(["115908"]);
  });

  it("serves the stored answer instead of previewing, once the work has one", async () => {
    const { db, previews, parked, stored } = fakeDb({ held: [PREVIEW] });

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [PREVIEW], partial: true });
    expect([previews, stored, parked]).toEqual([[], ["115908"], ["115908"]]);
  });

  it("serves a resting work from its stored answer, without previewing or parking", async () => {
    const { db, previews, parked, stored } = fakeDb({ guard: "no_coordinates", held: [PREVIEW] });

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [PREVIEW], partial: true });
    expect([previews, stored, parked]).toEqual([[], ["115908"], []]);
  });

  it("serves a genuine-empty marker without previewing or parking", async () => {
    const { db, previews, parked } = fakeDb({ guard: "empty" });
    const result = await pointsByBangumiId(db, "115908");
    expect(result.rows).toEqual([]);
    expect(result.partial).toBeUndefined();
    expect([previews, parked]).toEqual([[], []]);
  });

  it("serves a recent-attempt marker without previewing or parking", async () => {
    const { db, previews, parked } = fakeDb({ guard: "recently_attempted" });
    const result = await pointsByBangumiId(db, "115908");
    expect(result.rows).toEqual([]);
    expect(result.partial).toBe(true);
    expect([previews, parked]).toEqual([[], []]);
  });

  it("serves a live-running marker without previewing or parking", async () => {
    const { db, previews, parked } = fakeDb({ guard: "in_progress" });
    const result = await pointsByBangumiId(db, "115908");
    expect(result).toMatchObject({ rows: [], partial: true });
    expect([previews, parked]).toEqual([[], []]);
  });
});

describe("pointsByBangumiId on the first ask for a work nobody has fetched", () => {
  it("answers the published points, not partial, once the whole work was fetched and stored", async () => {
    const { db, previews, parked } = fakeDb({ wholeWork: "ingested", afterWholeWork: [PUBLISHED] });

    const result = await pointsByBangumiId(db, "115908");

    expect(result.rows.map((point) => point.id)).toEqual(["published-1"]);
    expect(result.partial).toBeUndefined();
    expect([previews, parked]).toEqual([[], []]);
  });

  it("answers the preview, with the work queued, when the work was ingested yet nothing is published", async () => {
    const { db, previews, parked } = fakeDb({ wholeWork: "ingested", afterWholeWork: [] });

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [PREVIEW], partial: true });
    expect([previews, parked]).toEqual([["115908"], ["115908"]]);
  });

  it("answers that the work has no points, without a preview, when the upstream has none", async () => {
    const { db, previews, wholeWorks } = fakeDb({ wholeWork: "empty" });

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [] });
    expect(result.partial).toBeUndefined();
    expect([previews, wholeWorks]).toEqual([[], ["115908"]]);
  });

  it("answers a sync in progress, without fetching or previewing, when another asker holds the work", async () => {
    const { db, previews } = fakeDb({ wholeWork: "held" });

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [], partial: true });
    expect(previews).toEqual([]);
  });

  it.each(["failed", "timed_out"] as const)("answers as it did before the whole fetch when it %s: the preview, with the work queued", async (outcome) => {
    const { db, previews, parked } = fakeDb({ wholeWork: outcome });

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [PREVIEW], partial: true });
    expect([previews, parked]).toEqual([["115908"], ["115908"]]);
  });
});

describe("pointsByBangumiId published semantics", () => {
  it("keeps the published-points path unchanged", async () => {
    const { db, previews, parked } = fakeDb({ rows: [PUBLISHED] });
    const result = await pointsByBangumiId(db, "115908");
    expect(result.rows.map((point) => point.id)).toEqual(["published-1"]);
    expect(result.synced_at).toBe("2026-07-17T00:00:00.000Z");
    expect(result.partial).toBeUndefined();
    expect([previews, parked]).toEqual([[], []]);
  });
});
