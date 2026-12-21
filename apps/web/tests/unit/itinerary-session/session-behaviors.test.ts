import { describe, expect, it, vi } from "vitest";
import { bangumiHueFor } from "../../../src/features/itinerary-session/bangumi-hue";
import { MICRO_BLOCK_FALLBACK_TEXT, parseMicroBlock } from "../../../src/features/itinerary-session/micro-blocks";
import { enqueueOfflineCheckIn, replayCheckInOutbox } from "../../../src/features/itinerary-session/outbox";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { SEED, makeRuntime } from "./fixtures";

const ENTRY = { entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T01:00:00.000Z", photoKey: "p-1", note: "arrived" };

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

describe("bangumi hue and closed micro-block catalog", () => {
  it("derives a deterministic in-range hue per Bangumi id", () => {
    const hue = bangumiHueFor("3302");
    expect(hue).toBe(bangumiHueFor("3302"));
    expect(Number.isInteger(hue)).toBe(true);
    expect(hue).toBeGreaterThanOrEqual(0);
    expect(hue).toBeLessThan(360);
    expect(bangumiHueFor("")).toBeGreaterThanOrEqual(0);
  });

  it("accepts the four catalog blocks and fails closed to plain text otherwise", () => {
    expect(parseMicroBlock({ kind: "WeatherRouteCompare", firstLabel: "Sat", firstSummary: "sun", secondLabel: "Sun", secondSummary: "rain" }).ok).toBe(true);
    expect(parseMicroBlock({ kind: "TransitWalkStrip", transitMinutes: 1, walkMinutes: 2 }).ok).toBe(true);
    expect(parseMicroBlock({ kind: "ClarifyChoiceChips", question: "q", choices: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }).ok).toBe(true);
    expect(parseMicroBlock({ kind: "PointHoursNotice", pointId: "a", state: "open" }).ok).toBe(true);
    expect(parseMicroBlock({ kind: "Unknown", text: "not allowed" })).toEqual({ ok: false, fallback: MICRO_BLOCK_FALLBACK_TEXT });
    expect(parseMicroBlock({ kind: "TransitWalkStrip", transitMinutes: -1, walkMinutes: 0 })).toEqual({ ok: false, fallback: MICRO_BLOCK_FALLBACK_TEXT });
  });
});

describe("offline check-in outbox", () => {
  it("enqueues, replays idempotently, and drops only accepted entries", async () => {
    const { workbench, guestStore } = makeRuntime();
    await enqueueOfflineCheckIn(guestStore, ENTRY);
    await enqueueOfflineCheckIn(guestStore, { ...ENTRY, entryId: "e-2", pointId: "b" });
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1")).toBe(2);
    expect(await guestStore.readCheckInOutbox()).toEqual([]);
    expect(workbench.outboxBatches).toHaveLength(1);
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1")).toBe(0);
    expect(workbench.outboxBatches).toHaveLength(1);
  });

  it("keeps the outbox intact when a sync fails and validates entries", async () => {
    const { workbench, guestStore } = makeRuntime();
    vi.spyOn(workbench, "syncCheckInOutbox").mockRejectedValueOnce(new Error("offline"));
    await enqueueOfflineCheckIn(guestStore, ENTRY);
    await expect(replayCheckInOutbox({ workbench, guestStore }, "dev-1")).rejects.toThrow("offline");
    expect(await guestStore.readCheckInOutbox()).toHaveLength(1);
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1")).toBe(1);
    await expect(enqueueOfflineCheckIn(guestStore, { ...ENTRY, entryId: "" })).rejects.toThrow("must not be empty");
    await expect(enqueueOfflineCheckIn(guestStore, { ...ENTRY, entryId: "e-3", note: "x".repeat(501) })).rejects.toThrow("too long");
  });

  it("chunks a large outbox into contract-sized batches", async () => {
    const { workbench, guestStore } = makeRuntime();
    for (let index = 0; index < 52; index += 1) {
      await enqueueOfflineCheckIn(guestStore, { ...ENTRY, entryId: `e-${String(index)}`, pointId: `p-${String(index)}` });
    }
    expect(await replayCheckInOutbox({ workbench, guestStore }, "dev-1")).toBe(52);
    expect(workbench.outboxBatches.map((batch) => batch.entries.length)).toEqual([50, 2]);
  });
});

describe("deferred auth claim on first save", () => {
  it("claims once, is retry-safe after a failed claim, and never duplicates SavedRoutes", async () => {
    const { ports, workbench } = makeRuntime();
    const claimSpy = vi.spyOn(workbench, "claimGuestDraft").mockRejectedValueOnce(new Error("not signed in"));
    const saveSpy = vi.spyOn(workbench, "saveRoute");
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
    expect(session.act({ type: "save_route", title: "Kyoto" }, "user").type).toBe("accepted");
    await flushMicrotasks();
    expect(claimSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy).not.toHaveBeenCalled();
    expect(session.act({ type: "save_route", title: "Kyoto" }, "user").type).toBe("accepted");
    await vi.waitFor(() => { expect(workbench.savedRoutes).toHaveLength(1); });
    expect(claimSpy).toHaveBeenCalledTimes(2);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(session.act({ type: "save_route", title: "Kyoto" }, "user").type).toBe("accepted");
    await flushMicrotasks();
    expect(claimSpy).toHaveBeenCalledTimes(2);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    session.dispose();
  });

  it("recovers after a failed saveRoute once the claim already succeeded", async () => {
    const { ports, workbench } = makeRuntime();
    vi.spyOn(workbench, "saveRoute").mockRejectedValueOnce(new Error("save failed"));
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
    expect(session.act({ type: "save_route", title: "Kyoto" }, "user").type).toBe("accepted");
    await flushMicrotasks();
    expect(workbench.savedRoutes).toHaveLength(0);
    expect(session.act({ type: "save_route", title: "Kyoto" }, "user").type).toBe("accepted");
    await vi.waitFor(() => { expect(workbench.savedRoutes).toHaveLength(1); });
    expect(workbench.claimedDevices).toEqual(["dev-1"]);
    session.dispose();
  });

  it("ignores a second save click while the first save is in flight", async () => {
    const { ports, workbench } = makeRuntime();
    let release: (() => void) | undefined;
    vi.spyOn(workbench, "claimGuestDraft").mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const saveSpy = vi.spyOn(workbench, "saveRoute");
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.act({ type: "save_route", title: "Kyoto" }, "user");
    session.act({ type: "save_route", title: "Kyoto" }, "user");
    await flushMicrotasks();
    expect(workbench.claimedDevices).toEqual([]);
    release?.();
    await vi.waitFor(() => { expect(workbench.savedRoutes).toHaveLength(1); });
    expect(saveSpy).toHaveBeenCalledTimes(1);
    session.dispose();
  });
});
