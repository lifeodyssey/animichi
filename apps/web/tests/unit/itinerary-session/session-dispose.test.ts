import { describe, expect, it, vi } from "vitest";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { SavedRouteSummary } from "../../../src/platform/ports";
import { SEED, makeRuntime } from "./fixtures";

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
