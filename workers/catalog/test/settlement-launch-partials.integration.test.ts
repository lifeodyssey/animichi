/**
 * Integration suite for the partial-fill settlement contract: a launch batch
 * whose verification never reaches the whole seven settles the publish-
 * VERIFIED truth of its batch, and a slot that never executed settles nothing
 * at all. Three independent falsifications the pre-fix code committed:
 *
 *   - a cross-work same-episode merge erases one batch work's every point:
 *     the batch's settlement must read back six committed works, never the
 *     fixed batch list's seven;
 *   - the day-two retry of the missing work, answered empty upstream, is a
 *     failed run — and still settles the same verified six, never seven with
 *     a clean failure ledger;
 *   - a slot whose atomic claim was already taken (works still missing) or
 *     whose prior batch never completed emits NO settlement line at all:
 *     nothing ran, nothing may settle.
 */
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { databaseDescribe } from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import {
  launchPool, openLaunchPlane, onlySettlement, runLaunchSlot,
  DAY2_SLOT_A_MS, SLOT_A_MS, SLOT_B_MS, truncateLaunchPlane,
} from "./settlement-launch-fixture";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;
    constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; }
  },
}));

let disposePlane: () => Promise<void>;
beforeAll(async () => { disposePlane = await openLaunchPlane(); }, 120_000);
beforeEach(() => truncateLaunchPlane());
afterAll(() => disposePlane());

/**
 * The healthy launch upstream with one controlled collapse: batch-A works
 * `1608` and `259` share one episode-1 spot within the merge radius
 * (the earlier-id row `gate-1608` wins the merge, so `259` never verifies),
 * and every other work keeps its own distinct coordinates. The works in
 * `emptyIds` answer with no points at all — the day-two retry's failed
 * fetch shape.
 */
function collapsingUpstream(emptyIds: ReadonlySet<string> = new Set()): void {
  const spread = new Map<string, number>();
  stubFetch((url) => {
    if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Launch Work", name_cn: "发布作品", eps: 12 });
    if (!url.includes("/anitabi/points/")) throw new Error(`unexpected upstream url: ${url}`);
    const id = url.split("/anitabi/points/")[1] ?? "";
    if (emptyIds.has(id)) return relayedResponse([]);
    if (id === "1608" || id === "259") {
      const nudge = id === "259" ? 0.00001 : 0;
      return relayedResponse([{ id: "gate-" + id, name: "正門", lat: 34.6571 + nudge, lng: 135.9486 + nudge, ep: 1, s: 30 }]);
    }
    if (!spread.has(id)) spread.set(id, spread.size);
    const offset = ((spread.get(id) ?? 0) + 2) / 100;
    return relayedResponse([{ id: "gate-" + id, name: "正門", lat: 34.6571 + offset, lng: 135.9486 + offset, ep: 1, s: 30 }]);
  });
}

databaseDescribe("a partial launch fill settles the publish-verified truth", () => {
  it("a merged-away work counts six on day one, and the empty day-two retry still cannot report seven", async () => {
    collapsingUpstream();
    const store = inMemoryObjectStore();
    const sinkLines: string[] = [];
    const sink = (line: string): void => { sinkLines.push(line); };

    // Day one: all seven rows commit, but `259`'s point merges away
    // behind `gate-1608` — the settlement counts the verified six.
    await runLaunchSlot(store, sink, SLOT_A_MS);
    const dayOne = onlySettlement(sinkLines);
    expect(dayOne).toMatchObject({
      kind: "first_fill", batch: "A", runId: "launch-2026-12-28-a",
      due: 7, committedWorks: 6, failures: 0, activated: false,
    });
    expect(dayOne.points).toBe(6);

    // The empty response records one fetch failure. Settlement still counts
    // the six verified works, including none of the merged-away points.
    sinkLines.length = 0;
    collapsingUpstream(new Set(["259"]));
    await runLaunchSlot(store, sink, DAY2_SLOT_A_MS);
    const retry = onlySettlement(sinkLines);
    expect(retry).toMatchObject({
      kind: "first_fill", batch: "A", runId: "launch-2026-12-29-a",
      committedWorks: 6, failures: 1, activated: false,
    });
    expect(retry.committedWorks).not.toBe(7);
  }, 240_000);
});

databaseDescribe("a slot that never executed emits no settlement at all", () => {
  it("a lost atomic claim over still-missing works emits only the slot skip", async () => {
    // The first delivery's row already exists — crashed, partial, whatever
    // status it carries, the insert loses. The replay must not burn upstream
    // and must not write a settlement the winner's line then has to fight.
    await launchPool().query(
      "INSERT INTO catalog_runs (run_id, status, started_at) VALUES ('launch-2026-12-28-a', 'failed', now())",
    );
    collapsingUpstream();
    const store = inMemoryObjectStore();
    const sinkLines: string[] = [];
    await runLaunchSlot(store, (line) => { sinkLines.push(line); }, SLOT_A_MS);
    expect(sinkLines).toEqual([expect.stringContaining("catalog_launch_slot")]);
    expect(sinkLines[0]).toContain("already_claimed");
  }, 240_000);

  it("batch B gated behind an incomplete batch A only emits a slot skip", async () => {
    collapsingUpstream();
    const store = inMemoryObjectStore();
    const sinkLines: string[] = [];
    await runLaunchSlot(store, (line) => { sinkLines.push(line); }, SLOT_B_MS);
    expect(sinkLines).toEqual([expect.stringContaining("catalog_launch_slot")]);
    expect(sinkLines[0]).toContain("prior_batch_incomplete");
  }, 240_000);
});
