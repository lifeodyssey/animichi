/**
 * SUT: the v2 Session contract schemas (`src/v2/`): GuestItineraryRequest,
 * CoLocatedStopGroup, DurationSplit, SwapStop, the check-in outbox, the
 * micro-blocks, and the SessionStreamPartV2 union. The v2 union must accept
 * every valid shape whole and fail closed on out-of-bounds dimensions,
 * unknown discriminants, and extra keys — boundary enforcement, not leniency.
 *
 * test-type: unit.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Point } from "../src/models.js";
import {
  COLOCATION_RADIUS_METERS,
  CURATED_STOP_LIMIT,
  MAX_CLARIFY_CHOICES,
  MAX_ITINERARY_POINTS,
  MAX_SWAP_CANDIDATES,
  MIN_CLARIFY_CHOICES,
  UNDO_WINDOW_MS,
} from "../src/v2/constants.js";
import {
  CheckInOutboxBatchRequestSchema,
  CoLocatedStopGroupSchema,
  DurationSplitSchema,
  GuestItineraryRequestSchema,
  SwapStopResponseSchema,
} from "../src/v2/itinerary.js";
import {
  ClarifyChoiceChipsSchema,
  MicroBlockSchema,
  SearchResultPointsSchema,
  PointHoursNoticeSchema,
  TransitWalkStripSchema,
  WeatherRouteCompareSchema,
} from "../src/v2/micro-blocks.js";
import {
  ItineraryDraftPartSchema,
  ScreenshotRecognitionPartSchema,
  SessionStreamPartV2Schema,
} from "../src/v2/chat-stream.js";

const point = Point.parse({
  id: "pt-1",
  name: "宇治橋",
  bangumi_id: "bgm-1",
  screenshot_url: "https://img.example/shot.jpg",
  latitude: 34.893,
  longitude: 135.8077,
});

function pointsOf(count: number): z.infer<typeof Point>[] {
  return Array.from({ length: count }, (_, index) => ({ ...point, id: `pt-${String(index)}` }));
}

const group = {
  groupId: "grp-1",
  anchorPointId: "pt-1",
  points: [point],
  swapCandidates: [],
};

const draftStop = {
  group,
  duration: { transitMinutes: 12, walkMinutes: 6, dwellMinutes: 40 },
};

describe("v2 constants", () => {
  it("pins the owner-locked dimensions", () => {
    expect(MAX_ITINERARY_POINTS).toBe(50);
    expect(CURATED_STOP_LIMIT).toBe(6);
    expect(COLOCATION_RADIUS_METERS).toBe(15);
    expect(MAX_SWAP_CANDIDATES).toBe(3);
    expect(UNDO_WINDOW_MS).toBe(6_000);
    expect(MIN_CLARIFY_CHOICES).toBe(2);
    expect(MAX_CLARIFY_CHOICES).toBe(6);
  });
});

describe("GuestItineraryRequestSchema", () => {
  it("accepts a single point id with no trip shape", () => {
    expect(GuestItineraryRequestSchema.safeParse({ pointIds: ["pt-1"] }).success).toBe(true);
  });

  it("accepts exactly 50 point ids", () => {
    const input = { pointIds: Array.from({ length: 50 }, (_, index) => `pt-${String(index)}`) };
    expect(GuestItineraryRequestSchema.safeParse(input).success).toBe(true);
  });

  it("refuses 51 point ids", () => {
    const input = { pointIds: Array.from({ length: 51 }, (_, index) => `pt-${String(index)}`) };
    expect(GuestItineraryRequestSchema.safeParse(input).success).toBe(false);
  });

  it("refuses an empty point id list", () => {
    expect(GuestItineraryRequestSchema.safeParse({ pointIds: [] }).success).toBe(false);
  });

  it("accepts a coordinate origin and rejects an unknown key", () => {
    const valid = { pointIds: ["pt-1"], origin: { lat: 34.8, lng: 135.8 }, pacing: "chill" };
    expect(GuestItineraryRequestSchema.safeParse(valid).success).toBe(true);
    expect(GuestItineraryRequestSchema.safeParse({ pointIds: ["pt-1"], surprise: 1 }).success).toBe(false);
  });
});

describe("CoLocatedStopGroupSchema", () => {
  it("accepts a group with 3 swap candidates", () => {
    expect(CoLocatedStopGroupSchema.safeParse({ ...group, swapCandidates: pointsOf(3) }).success).toBe(true);
  });

  it("refuses a 4th swap candidate", () => {
    expect(CoLocatedStopGroupSchema.safeParse({ ...group, swapCandidates: pointsOf(4) }).success).toBe(false);
  });

  it("refuses a group with no member points", () => {
    expect(CoLocatedStopGroupSchema.safeParse({ ...group, points: [] }).success).toBe(false);
  });

  it("accepts an anchor that names one of the member points", () => {
    const points = pointsOf(2);
    const valid = { ...group, anchorPointId: "pt-1", points };
    expect(CoLocatedStopGroupSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects an anchor no member point carries, on the anchorPointId path", () => {
    const points = pointsOf(2);
    const result = CoLocatedStopGroupSchema.safeParse({ ...group, anchorPointId: "pt-missing", points });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.some((issue) => issue.path.join(".") === "anchorPointId")).toBe(true);
  });
});

describe("DurationSplitSchema", () => {
  it("accepts whole-minute splits including zeroes", () => {
    expect(DurationSplitSchema.safeParse({ transitMinutes: 0, walkMinutes: 8, dwellMinutes: 30 }).success).toBe(true);
  });

  it("refuses fractional or negative minutes", () => {
    expect(DurationSplitSchema.safeParse({ transitMinutes: 2.5, walkMinutes: 8, dwellMinutes: 30 }).success).toBe(false);
    expect(DurationSplitSchema.safeParse({ transitMinutes: 2, walkMinutes: -1, dwellMinutes: 30 }).success).toBe(false);
  });
});

describe("SwapStopResponseSchema", () => {
  it("accepts the swapped arm with an undo token", () => {
    const swapped = { outcome: "swapped", group, undoToken: "undo-1" };
    expect(SwapStopResponseSchema.safeParse(swapped).success).toBe(true);
  });

  it("accepts the rejected arm and rejects an unknown outcome", () => {
    expect(SwapStopResponseSchema.safeParse({ outcome: "rejected", reason: "unknown_group" }).success).toBe(true);
    expect(SwapStopResponseSchema.safeParse({ outcome: "maybe", reason: "unknown_group" }).success).toBe(false);
  });
});

describe("CheckInOutboxBatchRequestSchema", () => {
  const entry = { entryId: "e-1", pointId: "pt-1", checkedInAt: "2026-12-20T03:00:00.000Z" };

  it("accepts one minimal entry and an entry with a note", () => {
    expect(CheckInOutboxBatchRequestSchema.safeParse({ deviceId: "dev-1", entries: [entry] }).success).toBe(true);
    expect(CheckInOutboxBatchRequestSchema.safeParse({ deviceId: "dev-1", entries: [{ ...entry, note: "n" }] }).success).toBe(true);
  });

  it("refuses a malformed timestamp and an empty batch", () => {
    expect(CheckInOutboxBatchRequestSchema.safeParse({ deviceId: "dev-1", entries: [{ ...entry, checkedInAt: "soon" }] }).success).toBe(false);
    expect(CheckInOutboxBatchRequestSchema.safeParse({ deviceId: "dev-1", entries: [] }).success).toBe(false);
  });
});

describe("MicroBlockSchema", () => {
  it("accepts each of the five kinds", () => {
    const blocks: unknown[] = [
      { kind: "WeatherRouteCompare", firstLabel: "Sat", firstSummary: "sun", secondLabel: "Sun", secondSummary: "rain" },
      { kind: "TransitWalkStrip", transitMinutes: 12, walkMinutes: 6 },
      { kind: "ClarifyChoiceChips", question: "Which?", choices: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
      { kind: "PointHoursNotice", pointId: "pt-1", state: "closing_soon" },
      { kind: "SearchResultPoints", points: [{ id: "pt-1", name: "宇治橋" }] },
    ];
    for (const block of blocks) {
      expect(MicroBlockSchema.safeParse(block).success).toBe(true);
    }
  });

  it("rejects an unknown kind and a missing kind", () => {
    expect(MicroBlockSchema.safeParse({ kind: "PonytailChart" }).success).toBe(false);
    expect(MicroBlockSchema.safeParse({ transitMinutes: 1, walkMinutes: 2 }).success).toBe(false);
  });

  it("enforces 2..6 clarify choices", () => {
    const choices = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `c-${String(index)}`, label: "x" }));
    expect(ClarifyChoiceChipsSchema.safeParse({ kind: "ClarifyChoiceChips", question: "q", choices: choices(1) }).success).toBe(false);
    expect(ClarifyChoiceChipsSchema.safeParse({ kind: "ClarifyChoiceChips", question: "q", choices: choices(6) }).success).toBe(true);
    expect(ClarifyChoiceChipsSchema.safeParse({ kind: "ClarifyChoiceChips", question: "q", choices: choices(7) }).success).toBe(false);
  });

});

describe("the micro-block revision and results rows", () => {
  it("the clarify revision rides optionally and must be an integer", () => {
    const base = { kind: "ClarifyChoiceChips", question: "q", choices: [{ id: "a", label: "A" }, { id: "b", label: "B" }] };
    expect(ClarifyChoiceChipsSchema.safeParse(base).success).toBe(true);
    expect(ClarifyChoiceChipsSchema.safeParse({ ...base, clarificationId: 7 }).success).toBe(true);
    expect(ClarifyChoiceChipsSchema.safeParse({ ...base, clarificationId: 1.5 }).success).toBe(false);
  });

  it("the search-results row enforces a non-empty bounded points list of id/name pairs", () => {
    expect(SearchResultPointsSchema.safeParse({ kind: "SearchResultPoints", points: [] }).success).toBe(false);
    expect(SearchResultPointsSchema.safeParse({ kind: "SearchResultPoints", points: [{ id: "", name: "x" }] }).success).toBe(false);
    const seven = Array.from({ length: 7 }, (_, index) => ({ id: `p-${String(index)}`, name: "x" }));
    expect(SearchResultPointsSchema.safeParse({ kind: "SearchResultPoints", points: seven }).success).toBe(false);
    expect(SearchResultPointsSchema.safeParse({ kind: "SearchResultPoints", points: [{ id: "pt-1", name: "宇治橋", extra: 1 }] }).success).toBe(false);
  });

  it("enforces integer strip minutes and the hours-state enum", () => {
    expect(TransitWalkStripSchema.safeParse({ kind: "TransitWalkStrip", transitMinutes: 1.2, walkMinutes: 6 }).success).toBe(false);
    expect(PointHoursNoticeSchema.safeParse({ kind: "PointHoursNotice", pointId: "pt-1", state: "maybe_open" }).success).toBe(false);
  });

  it("rejects extra keys on a strict arm", () => {
    const compare = {
      kind: "WeatherRouteCompare",
      firstLabel: "Sat",
      firstSummary: "sun",
      secondLabel: "Sun",
      secondSummary: "rain",
      extra: true,
    };
    expect(WeatherRouteCompareSchema.safeParse(compare).success).toBe(false);
  });
});

/** A recognition part whose metadata and candidates agree, overridable per test. */
function recognitionOf(screenshotCount: number, recognizedCount: number, candidates: unknown[]) {
  return { type: "screenshot_recognition", metadata: { screenshotCount, recognizedCount }, candidates };
}

describe("ScreenshotRecognitionPartSchema", () => {
  it("accepts candidates and a clarification when the counts agree", () => {
    const part = { ...recognitionOf(2, 1, [{ point, confidence: 0.9 }]), clarification: "which scene?" };
    expect(SessionStreamPartV2Schema.safeParse(part).success).toBe(true);
  });

  it("accepts a recognizedCount equal to its screenshotCount", () => {
    const candidates = [{ point, confidence: 0.9 }, { point, confidence: 0.8 }, { point, confidence: 0.7 }];
    expect(ScreenshotRecognitionPartSchema.safeParse(recognitionOf(3, 3, candidates)).success).toBe(true);
  });

  it("rejects a recognizedCount beyond its screenshotCount on the count path", () => {
    const result = ScreenshotRecognitionPartSchema.safeParse(recognitionOf(2, 3, []));
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.some((issue) => issue.path.join(".") === "metadata.recognizedCount")).toBe(true);
  });

  it("rejects a recognizedCount beyond MAX_ITINERARY_POINTS outright", () => {
    const part = recognitionOf(MAX_ITINERARY_POINTS, MAX_ITINERARY_POINTS + 1, []);
    expect(ScreenshotRecognitionPartSchema.safeParse(part).success).toBe(false);
  });

  it("rejects candidates without any recognition behind them", () => {
    expect(ScreenshotRecognitionPartSchema.safeParse(recognitionOf(1, 0, [{ point, confidence: 0.9 }])).success).toBe(false);
  });

  it("rejects candidates outnumbering the recognizedCount, on the candidates path", () => {
    const result = ScreenshotRecognitionPartSchema.safeParse(recognitionOf(2, 1, [{ point, confidence: 0.9 }, { point, confidence: 0.8 }]));
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.some((issue) => issue.path.join(".") === "candidates")).toBe(true);
  });

  it("rejects a positive recognizedCount with nothing to show for it", () => {
    expect(ScreenshotRecognitionPartSchema.safeParse(recognitionOf(2, 1, [])).success).toBe(false);
  });

  it("accepts zero recognized with no candidates and matching counts", () => {
    expect(ScreenshotRecognitionPartSchema.safeParse(recognitionOf(2, 0, [])).success).toBe(true);
    const pair = [{ point, confidence: 0.9 }, { point, confidence: 0.8 }];
    expect(ScreenshotRecognitionPartSchema.safeParse(recognitionOf(2, 2, pair)).success).toBe(true);
  });

  it("rejects an out-of-range confidence", () => {
    expect(SessionStreamPartV2Schema.safeParse(recognitionOf(1, 1, [{ point, confidence: 1.1 }])).success).toBe(false);
  });
});

describe("SessionStreamPartV2Schema", () => {
  it("accepts a fox_stage part", () => {
    expect(SessionStreamPartV2Schema.safeParse({ type: "fox_stage", stage: "curating" }).success).toBe(true);
  });

  it("accepts a draft with 6 curated stops and refuses a 7th", () => {
    const stops = (count: number) => Array.from({ length: count }, () => draftStop);
    const base = { type: "itinerary_draft", draftId: "d-1", duration: draftStop.duration, totalPointCount: 12 };
    expect(SessionStreamPartV2Schema.safeParse({ ...base, stops: stops(6) }).success).toBe(true);
    expect(SessionStreamPartV2Schema.safeParse({ ...base, stops: stops(7) }).success).toBe(false);
  });

  it("refuses a draft whose totalPointCount passes 50", () => {
    const part = { type: "itinerary_draft", draftId: "d-1", stops: [], duration: draftStop.duration, totalPointCount: 51 };
    expect(ItineraryDraftPartSchema.safeParse(part).success).toBe(false);
  });

  it("accepts a micro_block part and a session_error part", () => {
    const micro = { type: "micro_block", block: { kind: "TransitWalkStrip", transitMinutes: 3, walkMinutes: 9 } };
    const error = { type: "session_error", code: "session_expired", message: "expired", retryable: true };
    expect(SessionStreamPartV2Schema.safeParse(micro).success).toBe(true);
    expect(SessionStreamPartV2Schema.safeParse(error).success).toBe(true);
  });

  it("rejects an unknown stream type and an unregistered error code", () => {
    expect(SessionStreamPartV2Schema.safeParse({ type: "poem" }).success).toBe(false);
    const bad = { type: "session_error", code: "mystery", message: "m", retryable: false };
    expect(SessionStreamPartV2Schema.safeParse(bad).success).toBe(false);
  });

  it("accepts an assistant_message part and rejects its malformed twins", () => {
    const good = { type: "assistant_message", messageId: "m-1", text: "宇治橋から歩きましょう" };
    expect(SessionStreamPartV2Schema.safeParse(good).success).toBe(true);
    expect(SessionStreamPartV2Schema.safeParse({ type: "assistant_message", messageId: "", text: "x" }).success).toBe(false);
    expect(SessionStreamPartV2Schema.safeParse({ type: "assistant_message", messageId: "m-1", text: "" }).success).toBe(false);
    expect(SessionStreamPartV2Schema.safeParse({ ...good, foreign: 1 }).success).toBe(false);
  });

  it("rejects a part carrying a foreign key", () => {
    const part = { type: "fox_stage", stage: "planning", foreign: 1 };
    expect(SessionStreamPartV2Schema.safeParse(part).success).toBe(false);
  });
});
