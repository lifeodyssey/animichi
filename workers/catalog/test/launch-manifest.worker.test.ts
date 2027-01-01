/**
 * SUT: the launch first-fill manifest and slot arithmetic in
 * `src/ingest/launch-works.ts` — the exact 21 pinned ids, the three-slot UTC
 * layout, and the run-key shape the atomic claim is keyed by.
 */
import { describe, expect, it } from "vitest";
import { utcDateOf } from "../src/operational-config";
import {
  LAUNCH_BATCH_A,
  LAUNCH_BATCH_B,
  LAUNCH_BATCH_C,
  LAUNCH_BATCHES,
  LAUNCH_MAX_WORK_ATTEMPTS_PER_UTC_DAY,
  LAUNCH_WORK_IDS,
  launchManifestProblems,
  launchRunId,
  launchAttemptRunId,
  parseLaunchRunId,
  LAUNCH_MAX_ATTEMPTS_PER_SLOT_PER_UTC_DAY,
  launchSlotAt,
  type LaunchSlot,
} from "../src/ingest/launch-works";

/** Monday 2026-12-28 UTC: the three slot instants and a non-slot one. */
const SLOT_A_MS = Date.UTC(2026, 11, 28, 8, 17);
const SLOT_B_MS = Date.UTC(2026, 11, 28, 10, 17);
const SLOT_C_MS = Date.UTC(2026, 11, 28, 12, 17);
const OFF_SLOT_MS = Date.UTC(2026, 11, 28, 9, 17);

describe("launch manifest", () => {
  it("holds 21 unique positive work ids across three batches of seven", () => {
    expect(launchManifestProblems()).toEqual([]);
    expect(LAUNCH_WORK_IDS).toHaveLength(21);
    expect(LAUNCH_MAX_WORK_ATTEMPTS_PER_UTC_DAY).toBe(28);
    expect(LAUNCH_MAX_ATTEMPTS_PER_SLOT_PER_UTC_DAY).toBe(2);
    expect(new Set(LAUNCH_WORK_IDS).size).toBe(LAUNCH_WORK_IDS.length);
    expect(LAUNCH_BATCHES.map((batch) => [batch.slot, batch.hourUtc, batch.bangumiIds.length])).toEqual([
      ["a", 8, 7], ["b", 10, 7], ["c", 12, 7],
    ]);
  });

  it("carries the exact launch first-fill ids the code manifest is the source of truth for", () => {
    expect([...LAUNCH_BATCH_A]).toEqual(["160209", "259", "485", "927", "1424", "1608", "27364"]);
    expect([...LAUNCH_BATCH_B]).toEqual(["55113", "58949", "115908", "152091", "211089", "216371", "216372"]);
    expect([...LAUNCH_BATCH_C]).toEqual(["240038", "269235", "280837", "283643", "362577", "386195", "404480"]);
  });
});

describe("launch slot arithmetic", () => {
  it("maps each :17 slot hour to its batch and nothing else", () => {
    expect(launchSlotAt(SLOT_A_MS)?.slot).toBe("a");
    expect(launchSlotAt(SLOT_B_MS)?.slot).toBe("b");
    expect(launchSlotAt(SLOT_C_MS)?.slot).toBe("c");
    expect(launchSlotAt(OFF_SLOT_MS)).toBeNull();
    expect(launchSlotAt(Date.UTC(2026, 11, 28, 8, 18))).toBeNull();
  });

  it("keys the run row by UTC date and slot", () => {
    expect(utcDateOf(SLOT_A_MS)).toBe("2026-12-28");
    expect(launchRunId("2026-12-28", "b")).toBe("launch-2026-12-28-b");
  });
});

it.each([1, 2, 9, 10, 19, 20, Number.MAX_SAFE_INTEGER])("round trips launch attempt %i", (attempt) => {
  const id = launchAttemptRunId("2028-02-29", "c", attempt);
  expect(parseLaunchRunId(id)).toEqual({ utcDay: "2028-02-29", slot: "c", attempt });
});

it.each(["02-29-c", "02-28-d", "02-28-c-r0", "02-28-c-r1", "02-28-c-r02", "02-28-c-r9007199254740992"])("rejects %s", (tail) => {
  expect(parseLaunchRunId("launch-2026-" + tail)).toBeNull();
});
describe("launch attempt key minting", () => {
  it.each<[string, LaunchSlot, number]>([
    ["2026-13-45", "a", 1],
    ["2026-12-28", "a", 0],
    ["2026-12-28", "c", 1.5],
  ])("refuses to mint a key for %s slot %s attempt %s", (utcDay, slot, attempt) => {
    expect(() => launchAttemptRunId(utcDay, slot, attempt)).toThrow(RangeError);
  });
});
