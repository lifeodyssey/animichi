import { describe, expect, it, vi } from "vitest";
import { enqueueOfflineCheckIn, replayCheckInOutbox } from "../../../src/features/itinerary-session/outbox";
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

  it("stops replay when the abort signal fires before a chunk", async () => {
    const { workbench, guestStore } = makeRuntime();
    await enqueueOfflineCheckIn(guestStore, ENTRY);
    const controller = new AbortController();
    controller.abort();
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1", controller.signal)).toBe(0);
    expect(await guestStore.readCheckInOutbox()).toHaveLength(1);
  });
});
