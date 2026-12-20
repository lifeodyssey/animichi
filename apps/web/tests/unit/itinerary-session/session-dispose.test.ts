import { describe, expect, it, vi } from "vitest";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { SavedRouteSummary } from "../../../src/platform/ports";
import { DRAFT, SEED, makeRuntime } from "./fixtures";
import { createPendingGuestStore, disposeAndSettle } from "./pending-guest-store";

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

interface Pending {
  readonly promise: Promise<void>;
  resolve(): void;
  reject(error: Error): void;
}

function pending(): Pending {
  let resolveFn = (): void => undefined;
  let rejectFn = (_error: Error): void => undefined;
  const promise = new Promise<void>((resolve, reject) => {
    resolveFn = () => { resolve(); };
    rejectFn = reject;
  });
  return { promise, resolve: resolveFn, reject: rejectFn };
}

function pendingSave(name: string): { readonly promise: Promise<SavedRouteSummary>; resolve(): void } {
  let resolveFn = (): void => undefined;
  const route: SavedRouteSummary = { routeId: "r-1", title: name, pointCount: 2, updatedAt: "2026-12-20T00:00:00.000Z" };
  const promise = new Promise<SavedRouteSummary>((resolve) => { resolveFn = () => { resolve(route); }; });
  return { promise, resolve: resolveFn };
}

describe("itinerary-session dispose drains deferred claim", () => {
  it("aborts a deferred claim without invoking saveRoute or subscribers", async () => {
    const { ports, workbench } = makeRuntime();
    const claim = pending();
    const claimSpy = vi.spyOn(workbench, "claimGuestDraft").mockReturnValue(claim.promise);
    const saveSpy = vi.spyOn(workbench, "saveRoute");
    const subscriber = vi.fn();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
    session.subscribe(subscriber);
    expect(session.act({ type: "save_route", title: "Kyoto" }, "user").type).toBe("accepted");
    await flush();
    expect(claimSpy).toHaveBeenCalledTimes(1);
    subscriber.mockClear();
    session.dispose();
    claim.resolve();
    await flush();
    expect(saveSpy).not.toHaveBeenCalled();
    expect(subscriber).not.toHaveBeenCalled();
    expect(workbench.savedRoutes).toEqual([]);
  });

  it("swallows a rejected claim after dispose with zero callbacks", async () => {
    const { ports, workbench } = makeRuntime();
    const claim = pending();
    vi.spyOn(workbench, "claimGuestDraft").mockReturnValue(claim.promise);
    const saveSpy = vi.spyOn(workbench, "saveRoute");
    const subscriber = vi.fn();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.subscribe(subscriber);
    session.act({ type: "save_route", title: "Kyoto" }, "user");
    await flush();
    subscriber.mockClear();
    session.dispose();
    claim.reject(new Error("aborted"));
    await flush();
    expect(saveSpy).not.toHaveBeenCalled();
    expect(subscriber).not.toHaveBeenCalled();
  });
});

describe("itinerary-session dispose drains in-flight save", () => {
  it("ignores a settled saveRoute and never writes a draft after dispose", async () => {
    const { ports, workbench, guestStore } = makeRuntime();
    const save = pendingSave("Kyoto");
    vi.spyOn(workbench, "saveRoute").mockReturnValue(save.promise);
    const writeSpy = vi.spyOn(guestStore, "writeDraft");
    const subscriber = vi.fn();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.subscribe(subscriber);
    await flush();
    writeSpy.mockClear();
    session.act({ type: "save_route", title: "Kyoto" }, "user");
    await flush();
    subscriber.mockClear();
    session.dispose();
    save.resolve();
    await flush();
    expect(subscriber).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(session.act({ type: "dismiss_error" }, "user")).toMatchObject({ type: "rejected", reason: "session_disposed" });
  });
});

describe("itinerary-session dispose fences startup and stream writes", () => {
  it("cancels the seed draft write", async () => {
    const gated = createPendingGuestStore({ rejectOnAbort: true });
    const { ports } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports: { ...ports, guestStore: gated.store }, seed: SEED });
    expect(gated.pending).toHaveLength(1);
    const unhandled = await disposeAndSettle(gated, () => { session.dispose(); });
    expect(gated.pending[0]?.signal?.aborted).toBe(true);
    expect(gated.commits).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("cancels the stream draft write", async () => {
    const gated = createPendingGuestStore();
    const { ports } = makeRuntime({ streamParts: [DRAFT] });
    const session = createItinerarySession({ sessionId: "s-1", ports: { ...ports, guestStore: gated.store } });
    await vi.waitFor(() => { expect(gated.pending).toHaveLength(1); });
    const unhandled = await disposeAndSettle(gated, () => { session.dispose(); });
    expect(gated.commits).toEqual([]);
    expect(unhandled).toEqual([]);
  });
});

describe("itinerary-session dispose fences command draft writes", () => {
  it("cancels the swap draft write", async () => {
    const gated = createPendingGuestStore();
    const { ports } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports: { ...ports, guestStore: gated.store }, seed: SEED });
    gated.pending[0]?.settle();
    const committed = gated.commits.length;
    expect(session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user").type).toBe("accepted");
    expect(gated.pending).toHaveLength(2);
    const unhandled = await disposeAndSettle(gated, () => { session.dispose(); });
    expect(gated.commits).toHaveLength(committed);
    expect(unhandled).toEqual([]);
  });

  it("cancels the undo draft write", async () => {
    const gated = createPendingGuestStore();
    const { ports } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports: { ...ports, guestStore: gated.store }, seed: SEED });
    gated.pending[0]?.settle();
    expect(session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user").type).toBe("accepted");
    gated.pending[1]?.settle();
    const committed = gated.commits.length;
    expect(session.act({ type: "undo" }, "user").type).toBe("accepted");
    expect(gated.pending).toHaveLength(3);
    const unhandled = await disposeAndSettle(gated, () => { session.dispose(); });
    expect(gated.commits).toHaveLength(committed);
    expect(unhandled).toEqual([]);
  });
});

describe("itinerary-session superseded draft writes", () => {
  it("aborts a superseded write so a late settlement cannot overwrite newer state", async () => {
    const gated = createPendingGuestStore();
    const { ports } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports: { ...ports, guestStore: gated.store }, seed: SEED });
    expect(session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user").type).toBe("accepted");
    expect(gated.pending).toHaveLength(2);
    gated.pending[1]?.settle();
    gated.pending[0]?.settle();
    await flush();
    expect(gated.commits).toHaveLength(1);
    const clusters = JSON.parse(gated.commits[0]?.clustersJson ?? "[]") as { anchorPoint: { id: string } }[];
    expect(clusters[0]?.anchorPoint.id).toBe("b");
    session.dispose();
  });
});
