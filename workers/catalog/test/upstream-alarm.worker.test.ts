/**
 * The upstream alarms (#1784, extended for a coordinate-less answer): an ingest
 * that parks a refusal or a coordinate-less answer raises one report per source
 * while that source has no live episode of the same kind on record and never
 * for a fault, and the default alarm writes one structured error record per
 * kind. The ingest runs over the doubles in `./ingest-failure-doubles`.
 */
import { describe, expect, it, vi } from "vitest";
import { IngestErrorCode } from "../src/ingest/ingest-failure";
import { consoleUpstreamAlarm, type UpstreamReport } from "../src/ingest/upstream-alarm";
import {
  anitabiAnswering, anitabiWithMixedCoordinates, anitabiWithoutCoordinates, ingestAgainst, ingestOutcome, ingestStoring,
  parkedStore, publishing, WORK,
} from "./ingest-failure-doubles";

describe("the refusal alarm", () => {
  it("raises the first refusal from a source with what to do about it", async () => {
    const raised: UpstreamReport[] = [];

    await ingestAgainst(anitabiAnswering(403), parkedStore(), raised);

    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ code: IngestErrorCode.UpstreamRefused, upstream: "anitabi", workId: WORK });
    expect(raised[0]?.detail).toContain("retrying will not help");
  });

  it("stays silent while the same source already has a live refusal on record", async () => {
    const raised: UpstreamReport[] = [];
    const parked = parkedStore();
    parked.liveRefusals.add("anitabi");

    await ingestAgainst(anitabiAnswering(403), parked, raised);

    expect(raised).toEqual([]);
  });

  it("raises nothing for a fault", async () => {
    const raised: UpstreamReport[] = [];

    await ingestAgainst(anitabiAnswering(500), parkedStore(), raised);

    expect(raised).toEqual([]);
  });
});

describe("the coordinate-less alarm", () => {
  it("raises the source once, with the point count, when nothing could be stored", async () => {
    const raised: UpstreamReport[] = [];

    const result = await ingestStoring(anitabiWithoutCoordinates(3), parkedStore(), 0, raised);

    expect(result).toMatchObject({ status: "failed" });
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ code: IngestErrorCode.NoCoordinates, upstream: "anitabi", workId: WORK });
    expect(raised[0]?.detail).toContain("3 points");
  });

  it("stays silent while the same source already has a live coordinate-less answer on record", async () => {
    const raised: UpstreamReport[] = [];
    const parked = parkedStore();
    parked.liveCoordinateLess.add("anitabi");

    await ingestStoring(anitabiWithoutCoordinates(3), parked, 0, raised);

    expect(raised).toEqual([]);
  });

  it("stays silent for a work of which some points were stored", async () => {
    const raised: UpstreamReport[] = [];
    const parked = parkedStore();

    const result = await ingestStoring(anitabiWithMixedCoordinates(), parked, 1, raised);

    expect(result).toMatchObject({ status: "ingested", pointCount: 1 });
    expect(parked.failures).toEqual([]);
    expect(raised).toEqual([]);
  });

  it("is independent of a refusal episode from the same source", async () => {
    const raised: UpstreamReport[] = [];
    const parked = parkedStore();
    parked.liveRefusals.add("anitabi");

    await ingestStoring(anitabiWithoutCoordinates(3), parked, 0, raised);

    expect(raised).toHaveLength(1);
    expect(raised[0]?.code).toBe(IngestErrorCode.NoCoordinates);
  });
});

describe("a run that lost its claim", () => {
  it("raises no refusal alarm: the park it could not write is not an episode", async () => {
    const raised: UpstreamReport[] = [];

    const result = await ingestOutcome(anitabiAnswering(403), parkedStore({ claimLost: true }), raised);

    expect(result).toMatchObject({ status: "claim_lost" });
    expect(raised).toEqual([]);
  });

  it("raises no coordinate-less alarm for the same reason", async () => {
    const raised: UpstreamReport[] = [];

    const result = await ingestOutcome(
      anitabiWithoutCoordinates(3), parkedStore({ claimLost: true }), raised, publishing(0),
    );

    expect(result).toMatchObject({ status: "claim_lost" });
    expect(raised).toEqual([]);
  });
});

describe("the default upstream alarm", () => {
  it("writes one structured error record keyed on the refusal event", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const report = { code: IngestErrorCode.UpstreamRefused, upstream: "anitabi", workId: WORK, detail: "refused" } as const;

    consoleUpstreamAlarm().upstreamAlarm(report);

    expect(error).toHaveBeenCalledExactlyOnceWith({
      event: "ingest.upstream_refused", upstream: "anitabi", work_id: WORK, detail: "refused",
    });
    error.mockRestore();
  });

  it("writes one structured error record keyed on the coordinate-less event", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const report = { code: IngestErrorCode.NoCoordinates, upstream: "anitabi", workId: WORK, detail: "no coordinates" } as const;

    consoleUpstreamAlarm().upstreamAlarm(report);

    expect(error).toHaveBeenCalledExactlyOnceWith({
      event: "ingest.upstream_no_coordinates", upstream: "anitabi", work_id: WORK, detail: "no coordinates",
    });
    error.mockRestore();
  });
});
