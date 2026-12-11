import { describe, expect, it, vi } from "vitest";
import { pointsByBangumiId, type WorkPointsPort } from "../src/adapters/inbound/http/work-points";
import { PREVIEW, PUBLISHED, fakeDb } from "./work-points.fixtures";

describe("pointsByBangumiId tiered ingest", () => {
  it("parks an uncovered work and returns its preview without starting the pipeline", async () => {
    const { db, previews, parked } = fakeDb();

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [PREVIEW], partial: true });
    expect(previews).toEqual(["115908"]);
    expect(parked).toEqual(["115908"]);
  });

  it("asks for no preview when the failed whole fetch left an answer on record that has no point to place", async () => {
    const { db, previews, parked, wholeWorks } = fakeDb({ wholeWork: "failed" });
    db.storedPreview = vi.fn<WorkPointsPort["storedPreview"]>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ bangumiId: "115908", points: [] });

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [], partial: true });
    expect([wholeWorks, previews, parked]).toEqual([["115908"], [], ["115908"]]);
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

describe("pointsByBangumiId for an answer with no point it can place", () => {
  it("serves an answer on record with no point it can place as an empty preview, asking the upstream nothing", async () => {
    const { db, previews, parked, stored, wholeWorks } = fakeDb({ held: [] });

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [], partial: true });
    expect([previews, stored, parked, wholeWorks]).toEqual([[], ["115908"], ["115908"], []]);
  });

  it("serves a resting work with no answer on record as a sync in progress", async () => {
    const { db, previews, parked } = fakeDb({ guard: "no_coordinates" });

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

});

describe("pointsByBangumiId on the first ask when an answer is on record or the ceiling is spent", () => {
  it("fetches nothing when an answer is already on record: it serves that answer and queues the work", async () => {
    const { db, previews, parked, wholeWorks } = fakeDb({ held: [PREVIEW], wholeWork: "ingested" });

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [PREVIEW], partial: true });
    expect([wholeWorks, previews, parked]).toEqual([[], [], ["115908"]]);
  });

  it("asks for no preview when the egress's ceiling is spent: a sync in progress, nothing on record", async () => {
    const { db, previews } = fakeDb({ wholeWork: "over_ceiling" });

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [], partial: true });
    expect(previews).toEqual([]);
  });

  it("serves an answer that appeared on record meanwhile, and asks for no preview, when the ceiling is spent", async () => {
    const { db, previews } = fakeDb({ wholeWork: "over_ceiling" });
    db.storedPreview = vi.fn<WorkPointsPort["storedPreview"]>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ bangumiId: "115908", points: [PREVIEW] });

    const result = await pointsByBangumiId(db, "115908");

    expect(result).toMatchObject({ rows: [PREVIEW], partial: true });
    expect(previews).toEqual([]);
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
