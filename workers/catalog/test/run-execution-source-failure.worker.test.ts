/**
 * SUT: `recordSourceFailure` and the stop-on-refusal loop in
 * `src/ingest/run-execution.ts` — the launch batch's
 * `record-and-stop-on-refusal` policy.
 *
 * Every source failure reaches the run's own ledger; only a SYSTEM refusal
 * stops the serial batch (the next work would hit the same refusal); a work
 * that ingested records nothing at all. The ports are the coherent in-memory
 * wiring of `fakes/run-recorder.ts`, so the protocol under test is the real one.
 */
import { describe, expect, it } from "vitest";
import { runDailyIngestWith, type RunPlan } from "../src/ingest/daily-run";
import { dailyPolicy } from "../src/operational-config";
import { runRecorder } from "./fakes/run-recorder";

/** A fixed epoch: the plan's clock, and the lease the recorder's claim stamps. */
const EPOCH = 1_723_000_000_000;

/** The launch policy's one override over the production daily policy. */
function plan(ids: readonly string[]): RunPlan {
  return {
    runId: "launch-2026-12-28-a",
    epochMs: EPOCH,
    discovery: [],
    knownIds: new Set<string>(),
    tiered: ids.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null })),
    policy: { ...dailyPolicy(), sourceFailures: "record-and-stop-on-refusal" },
  };
}

/** The works the recorder was asked to ingest, in order. */
function ingested(calls: readonly string[]): readonly string[] {
  return calls.filter((call) => call.startsWith("ingest:"));
}

describe("the launch policy's record-and-stop-on-refusal loop", () => {
  it("records the refused work and stops before the next work", async () => {
    const recorder = runRecorder(EPOCH);
    recorder.setOutcome({
      outcome: "fetchFailed",
      source: "anitabi",
      attempted: ["bangumi", "anitabi"],
      reason: "the anitabi egress refused this request (ceiling)",
      systemRefusal: true,
    });
    const snapshot = await runDailyIngestWith(recorder.ports, plan(["w1", "w2"]));
    expect(ingested(recorder.calls())).toEqual(["ingest:w1"]);
    expect(snapshot.failures).toEqual([
      { bangumiId: "w1", stage: "fetch", reason: "the anitabi egress refused this request (ceiling)" },
    ]);
  });
  it("records an ordinary source failure and keeps the batch going", async () => {
    const recorder = runRecorder(EPOCH);
    recorder.setOutcome({
      outcome: "fetchFailed",
      source: "bangumi",
      attempted: ["bangumi"],
      reason: "upstream down",
    });
    const snapshot = await runDailyIngestWith(recorder.ports, plan(["w1", "w2"]));
    expect(ingested(recorder.calls())).toEqual(["ingest:w1", "ingest:w2"]);
    expect(snapshot.failures).toEqual([
      { bangumiId: "w1", stage: "fetch", reason: "upstream down" },
      { bangumiId: "w2", stage: "fetch", reason: "upstream down" },
    ]);
  });
  it("records nothing for a work that ingested", async () => {
    const recorder = runRecorder(EPOCH);
    recorder.setOutcome({ outcome: "ingested" });
    const snapshot = await runDailyIngestWith(recorder.ports, plan(["w1", "w2"]));
    expect(ingested(recorder.calls())).toEqual(["ingest:w1", "ingest:w2"]);
    expect(snapshot.failures).toEqual([]);
  });
});
