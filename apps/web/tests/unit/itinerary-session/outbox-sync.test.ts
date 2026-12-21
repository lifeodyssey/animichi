import { describe, expect, it, vi } from "vitest";
import { enqueueOfflineCheckIn, replayCheckInOutbox } from "../../../src/features/itinerary-session/outbox";
import type { GuestStorePort } from "../../../src/platform/ports";
import { createMemoryGuestStore } from "../../../src/platform/guest-store/memory";
import { makeRuntime } from "./fixtures";

const ENTRY = { entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T01:00:00.000Z", photoKey: undefined, note: undefined };
const SECOND = { ...ENTRY, entryId: "e-2", pointId: "b" };

describe("offline check-in outbox per-entry persistence", () => {
  it("replays, duplicates as already_applied, and keeps failed entries for retry", async () => {
    const { workbench, guestStore } = makeRuntime({ failSyncEntry: (_deviceId, entry) => entry.entryId === "e-2" ? "temporary" : undefined });
    await enqueueOfflineCheckIn(guestStore, ENTRY);
    await enqueueOfflineCheckIn(guestStore, SECOND);
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1")).toBe(1);
    expect((await guestStore.readCheckInOutbox()).map((entry) => entry.entryId)).toEqual(["e-2"]);
    await enqueueOfflineCheckIn(guestStore, ENTRY);
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1")).toBe(1);
    expect((await guestStore.readCheckInOutbox()).map((entry) => entry.entryId)).toEqual(["e-2"]);
  });

  it("returns failed status from partial batches and drops only accepted or already-applied ids", async () => {
    const { workbench, guestStore } = makeRuntime();
    vi.spyOn(workbench, "syncCheckInOutbox").mockResolvedValueOnce({
      results: [
        { entryId: "e-1", status: "already_applied" },
        { entryId: "e-2", status: "failed", reason: "rejected" },
      ],
    });
    await enqueueOfflineCheckIn(guestStore, ENTRY);
    await enqueueOfflineCheckIn(guestStore, SECOND);
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1")).toBe(1);
    expect((await guestStore.readCheckInOutbox()).map((entry) => entry.entryId)).toEqual(["e-2"]);
  });

  it("retains unsent entries across a crash or reload and replays them on reconnect", async () => {
    const guestStore = createMemoryGuestStore({ outbox: [ENTRY] });
    const offline = makeRuntime();
    vi.spyOn(offline.workbench, "syncCheckInOutbox").mockRejectedValueOnce(new Error("offline"));
    await expect(replayCheckInOutbox({ workbench: offline.workbench, guestStore }, "dev-1")).rejects.toThrow("offline");
    expect((await guestStore.readCheckInOutbox()).map((entry) => entry.entryId)).toEqual(["e-1"]);
    const online = makeRuntime();
    expect(await replayCheckInOutbox({ workbench: online.workbench, guestStore }, "dev-1")).toBe(1);
    expect(await guestStore.readCheckInOutbox()).toEqual([]);
  });

});

describe("offline check-in outbox dedupe and sync abort boundaries", () => {
  it("dedupes duplicate outbox ids before syncing and dropping", async () => {
    const base = createMemoryGuestStore({ outbox: [ENTRY] });
    const drops: string[][] = [];
    const guestStore: GuestStorePort = {
      ...base,
      readCheckInOutbox: () => Promise.resolve([ENTRY, { ...ENTRY, pointId: "b" }]),
      dropCheckIns: (ids) => { drops.push([...ids]); return Promise.resolve(); },
    };
    const { workbench } = makeRuntime();
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1")).toBe(1);
    expect(workbench.outboxBatches[0]?.entries.map((entry) => entry.entryId)).toEqual(["e-1"]);
    expect(drops).toEqual([["e-1"]]);
  });

  it("stops before syncing when the abort becomes visible as a chunk begins", async () => {
    const { workbench, guestStore } = makeRuntime();
    await enqueueOfflineCheckIn(guestStore, ENTRY);
    const syncSpy = vi.spyOn(workbench, "syncCheckInOutbox");
    let reads = 0;
    const signal = { get aborted() { reads += 1; return reads > 1; } } as unknown as AbortSignal;
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1", signal)).toBe(0);
    expect(syncSpy).not.toHaveBeenCalled();
    expect(await guestStore.readCheckInOutbox()).toHaveLength(1);
  });

  it("keeps entries when the signal aborts during sync or when all results fail", async () => {
    const { workbench, guestStore } = makeRuntime();
    await enqueueOfflineCheckIn(guestStore, ENTRY);
    const controller = new AbortController();
    vi.spyOn(workbench, "syncCheckInOutbox").mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve({ results: [{ entryId: "e-1", status: "accepted" }] });
    });
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1", controller.signal)).toBe(0);
    expect(await guestStore.readCheckInOutbox()).toHaveLength(1);
    vi.spyOn(workbench, "syncCheckInOutbox").mockResolvedValueOnce({
      results: [{ entryId: "e-1", status: "failed", reason: "rejected" }],
    });
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1")).toBe(0);
    expect(await guestStore.readCheckInOutbox()).toHaveLength(1);
  });

});

describe("offline check-in outbox drop abort boundary", () => {
  it("reports zero when the signal aborts while dropping accepted entries", async () => {
    const { workbench, guestStore } = makeRuntime();
    await enqueueOfflineCheckIn(guestStore, ENTRY);
    const controller = new AbortController();
    const drop = guestStore.dropCheckIns.bind(guestStore);
    vi.spyOn(guestStore, "dropCheckIns").mockImplementationOnce(async (ids) => {
      controller.abort();
      await drop(ids);
    });
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1", controller.signal)).toBe(0);
    expect(await guestStore.readCheckInOutbox()).toEqual([]);
  });

  it("stops replay when the abort signal fires before a chunk", async () => {
    const { workbench, guestStore } = makeRuntime();
    await enqueueOfflineCheckIn(guestStore, ENTRY);
    const controller = new AbortController();
    controller.abort();
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1", controller.signal)).toBe(0);
    expect(await guestStore.readCheckInOutbox()).toHaveLength(1);
  });
});
