import { ORPCError } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import type { IngestLifecycle, IngestResult } from "../src/ingest/ingest-bangumi";
import { RequestBudget } from "../src/ingest/request-budget";
import { WholeWorkIngest, type WholeWorkOutcome } from "../src/ingest/whole-work";

/**
 * The first ask's whole-work run (`ingest/whole-work.ts`) over a scripted ingest
 * lifecycle: how each way a run can end is reported, that a stopped run gives
 * its claim back, and that a caller who left is never reported as an outcome.
 */

const CLAIM = { workId: "276", startedAt: "2026-12-09T00:00:00.000Z" };

/** A lifecycle that hands out the claim, runs as `run` says, and records every release. */
function lifecycle(run: () => Promise<IngestResult>, claim: Awaited<ReturnType<IngestLifecycle["claim"]>> = CLAIM) {
  const released: string[] = [];
  const ingest: IngestLifecycle = {
    guard: () => Promise.resolve("ready"),
    ensurePending: () => Promise.resolve(),
    claim: () => Promise.resolve(claim),
    runClaimed: run,
    release: (held) => { released.push(held.workId); return Promise.resolve("recorded"); },
  };
  return { ingest, released };
}

function wholeWork(ingest: IngestLifecycle, request: { signal?: AbortSignal; limit?: AbortSignal; waitUntil?: (run: Promise<unknown>) => void } = {}) {
  const budget = new RequestBudget({ now: () => 0, timeout: () => request.limit ?? new AbortController().signal });
  return new WholeWorkIngest(ingest, { budget, signal: request.signal, waitUntil: request.waitUntil });
}

/** A run the time limit ends: the limit fires and the run rejects with its reason. */
function endedByLimit(limit: AbortController): () => Promise<IngestResult> {
  return () => {
    const reason = new DOMException("limit", "TimeoutError");
    limit.abort(reason);
    return Promise.reject(reason);
  };
}

describe("WholeWorkIngest.run: how a run ends", () => {
  it.each<[IngestResult, WholeWorkOutcome]>([
    [{ status: "ingested", pointCount: 3 }, "ingested"],
    [{ status: "empty", reason: "no points" }, "empty"],
    [{ status: "failed", reason: "refused" }, "failed"],
    [{ status: "failed", reason: "refused", refusal: "ceiling" }, "over_ceiling"],
    [{ status: "failed", reason: "refused", refusal: "upstream-timeout" }, "failed"],
    [{ status: "claim_lost" }, "held"],
    [{ status: "in_progress" }, "held"],
  ])("reports a run that ends %j as %s, with no claim to give back", async (result, outcome) => {
    const { ingest, released } = lifecycle(() => Promise.resolve(result));

    await expect(wholeWork(ingest).run("276")).resolves.toBe(outcome);
    expect(released).toEqual([]);
  });

  it.each([["empty", "empty"], ["in_progress", "held"], ["recently_attempted", "held"]] as const)(
    "reports a work whose marker is %s, which it could not claim, as %s without running",
    async (marker, outcome) => {
      const run = vi.fn<() => Promise<IngestResult>>();
      const { ingest } = lifecycle(run, marker);

      await expect(wholeWork(ingest).run("276")).resolves.toBe(outcome);
      expect(run).not.toHaveBeenCalled();
    },
  );

});

describe("WholeWorkIngest.run: a run that is stopped or that throws", () => {
  it("reports the time limit as timed_out, and gives the claim back", async () => {
    const limit = new AbortController();
    const { ingest, released } = lifecycle(endedByLimit(limit));

    await expect(wholeWork(ingest, { limit: limit.signal }).run("276")).resolves.toBe("timed_out");
    expect(released).toEqual(["276"]);
  });

  it("rethrows the reason a caller left with, and gives the claim back", async () => {
    const caller = new AbortController();
    const reason = new Error("the asker left");
    const { ingest, released } = lifecycle(() => { caller.abort(reason); return Promise.reject(reason); });

    await expect(wholeWork(ingest, { signal: caller.signal }).run("276")).rejects.toBe(reason);
    expect(released).toEqual(["276"]);
  });

  it("reports a parked upstream failure, the typed 502 the run rethrows, as failed", async () => {
    const { ingest } = lifecycle(() => Promise.reject(new ORPCError("UPSTREAM_UNAVAILABLE", { status: 502 })));

    await expect(wholeWork(ingest).run("276")).resolves.toBe("failed");
  });

  it("rethrows anything else it cannot account for", async () => {
    const { ingest } = lifecycle(() => Promise.reject(new Error("a bug")));

    await expect(wholeWork(ingest).run("276")).rejects.toThrow("a bug");
  });

  it("still reports how the run ended when the claim cannot be given back", async () => {
    const limit = new AbortController();
    const { ingest } = lifecycle(endedByLimit(limit));
    ingest.release = () => Promise.reject(new Error("runtime closed"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(wholeWork(ingest, { limit: limit.signal }).run("276")).resolves.toBe("timed_out");
  });

  it("answers as it would have when the host refuses to hold the run", async () => {
    const { ingest } = lifecycle(() => Promise.resolve({ status: "ingested", pointCount: 1 }));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const refusing = () => { throw new TypeError("waitUntil is not a function"); };

    await expect(wholeWork(ingest, { waitUntil: refusing }).run("276")).resolves.toBe("ingested");
  });
});
