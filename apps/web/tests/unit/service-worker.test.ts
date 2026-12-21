/**
 * SUT: `public/sw.js` — the network-first navigation shell (Devin review r6
 * finding 4): `/walk/*` navigations must join `/anime/*` in the offline
 * fallback so a field-walk reload boots the shell and the walk's own
 * route-keyed snapshot decides what the walker sees, while API and user-data
 * responses NEVER enter the cache. The classic script registers listeners on
 * a fabricated global scope; each test drives the fetch listener directly.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushAsync } from "./field-walk/walk-fixtures";
import { answer, installScope, messageListenerOf, networkOk } from "./sw-harness";
import type { SwHarness, SwMessageSender } from "./sw-harness";

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllGlobals(); });


describe("sw.js walk navigation shell", () => {
  it("serves /walk/:id network-first and caches the shell for offline", async () => {
    const harness = installScope();
    harness.fetchMock.mockResolvedValue(networkOk());
    const response = await answer(harness, "https://app.test/walk/route-1");
    expect(response?.status).toBe(200);
    expect(await response?.text()).toContain("shell");
    expect(harness.cache.has("https://app.test/walk/route-1")).toBe(true);
  });

  it("an offline /walk/:id reload falls back to the cached shell", async () => {
    const harness = installScope();
    harness.cache.set("https://app.test/walk/route-1", networkOk("<html>cached</html>"));
    harness.fetchMock.mockRejectedValue(new TypeError("offline"));
    const response = await answer(harness, "https://app.test/walk/route-1");
    expect(await response?.text()).toContain("cached");
  });

  it("/anime navigations keep their existing network-first behavior", async () => {
    const harness = installScope();
    harness.fetchMock.mockResolvedValue(networkOk("<html>anime</html>"));
    const response = await answer(harness, "https://app.test/anime/123");
    expect(await response?.text()).toContain("anime");
  });

  it("an offline walk navigation without a cache entry propagates the failure", async () => {
    const harness = installScope();
    harness.fetchMock.mockRejectedValue(new TypeError("offline"));
    const response = answer(harness, "https://app.test/walk/never-visited");
    await expect(response).rejects.toThrow("offline");
  });

});

describe("sw.js shared walk shell fallback", () => {
  it("an offline navigation to a DIFFERENT walk route falls back to the shared shell", async () => {
    const harness = installScope();
    harness.fetchMock.mockResolvedValueOnce(networkOk("<html>walkshell</html>"));
    await answer(harness, "https://app.test/walk/route-a");
    expect(harness.cache.has("https://app.test/__walk-shell__")).toBe(true);
    harness.fetchMock.mockRejectedValue(new TypeError("offline"));
    const response = await answer(harness, "https://app.test/walk/route-b");
    expect(response?.status).toBe(200);
    expect(await response?.text()).toContain("walkshell");
  });

  it("a warm message caches the shared shell without any navigation", async () => {
    const harness = installScope();
    harness.fetchMock.mockResolvedValue(networkOk("<html>warmed</html>"));
    await import("../../public/sw.js");
    const message = harness.listeners.get("message") as unknown as ((event: { data: { type: string; url: string } }) => void) | undefined;
    message?.({ data: { type: "WARM_WALK_SHELL", url: "https://app.test/walk/route-spa" } });
    await flushAsync(20);
    expect(harness.cache.has("https://app.test/__walk-shell__")).toBe(true);
    harness.fetchMock.mockRejectedValue(new TypeError("offline"));
    const response = await answer(harness, "https://app.test/walk/route-other");
    expect(await response?.text()).toContain("warmed");
  });

  it("exact-URL cache still wins over the shared shell for the same walk", async () => {
    const harness = installScope();
    harness.cache.set("https://app.test/walk/route-a", networkOk("<html>exact</html>"));
    harness.cache.set("https://app.test/__walk-shell__", networkOk("<html>shared</html>"));
    harness.fetchMock.mockRejectedValue(new TypeError("offline"));
    const response = await answer(harness, "https://app.test/walk/route-a");
    expect(await response?.text()).toContain("exact");
  });

});

describe("sw.js cache-write resilience", () => {
  it("a rejecting cache write never overrides the live 200 response", async () => {
    const harness = installScope();
    const quota = new DOMException("quota", "QuotaExceededError");
    const cacheObject = {
      put: () => Promise.reject(quota),
      match: () => Promise.resolve(undefined),
    };
    vi.stubGlobal("caches", { open: () => Promise.resolve(cacheObject) });
    harness.fetchMock.mockResolvedValue(networkOk("<html>live</html>"));
    const response = await answer(harness, "https://app.test/walk/route-live");
    expect(response?.status).toBe(200);
    expect(await response?.text()).toContain("live");
  });

  it("an offline navigation still falls back when the cache READS fine", async () => {
    const harness = installScope();
    harness.cache.set("https://app.test/walk/route-1", networkOk("<html>cached</html>"));
    harness.fetchMock.mockRejectedValue(new TypeError("offline"));
    const response = await answer(harness, "https://app.test/walk/route-1");
    expect(await response?.text()).toContain("cached");
  });
});

describe("sw.js non-navigation interception rules", () => {
  it("/api responses are never intercepted even as navigations fail outside the shell paths", async () => {
    const harness = installScope();
    harness.fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    expect(await answer(harness, "https://app.test/api/config")).toBeUndefined();
    expect(harness.cache.size).toBe(0);
  });

  it("/v1 requests are never intercepted and never cached", async () => {
    const harness = installScope();
    harness.fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    expect(await answer(harness, "https://app.test/v1/users/saved-routes")).toBeUndefined();
  });

  it("non-navigation walk requests (assets, data) are not shell-cached", async () => {
    const harness = installScope();
    harness.fetchMock.mockResolvedValue(networkOk());
    await import("../../public/sw.js");
    const listener = harness.listeners.get("fetch");
    let responded = false;
    listener?.({ request: new Request("https://app.test/walk/route-1"), respondWith: () => { responded = true; }, waitUntil: () => undefined });
    expect(responded).toBe(false);
  });
});


function expectNothingHappened(harness: SwHarness): void {
  expect(harness.fetchMock).not.toHaveBeenCalled();
  expect(harness.cache.size).toBe(0);
}

async function expectRejects(harness: SwHarness, send: SwMessageSender, messages: readonly { url: string; origin?: string }[]): Promise<void> {
  for (const message of messages) send({ data: { type: "WARM_WALK_SHELL", url: message.url }, ...(message.origin === undefined ? {} : { origin: message.origin }) });
  await flushAsync(10);
  expectNothingHappened(harness);
}

describe("sw.js warm message trust boundary", () => {
  it("a cross-origin warm URL makes zero fetches and zero cache writes", async () => {
    const harness = installScope();
    await expectRejects(harness, await messageListenerOf(harness), [{ url: "https://evil.example/walk/a" }]);
  });

  it("a cross-origin message origin makes zero fetches and zero cache writes", async () => {
    const harness = installScope();
    await expectRejects(harness, await messageListenerOf(harness), [{ url: "https://app.test/walk/a", origin: "https://evil.example" }]);
  });

  it("a same-origin API path or a malformed URL never warms", async () => {
    const harness = installScope();
    await expectRejects(harness, await messageListenerOf(harness), [
      { url: "https://app.test/v1/users/saved-routes" }, { url: "https://app.test/api/healthz" }, { url: "not a url at all::" },
    ]);
  });

  it("a valid same-origin walk warm goes through waitUntil and fetches credential-free", async () => {
    const harness = installScope();
    harness.fetchMock.mockResolvedValue(networkOk("<html>ok</html>"));
    const send = await messageListenerOf(harness);
    const waited: Promise<unknown>[] = [];
    send({ data: { type: "WARM_WALK_SHELL", url: "https://app.test/walk/a" }, waitUntil: (task) => { waited.push(task); } });
    await flushAsync(20);
    expect(waited).toHaveLength(1);
    expect(harness.fetchMock).toHaveBeenCalledTimes(1);
    expect(harness.fetchMock.mock.calls[0]?.[1]).toEqual({ credentials: "omit" });
    expect(harness.cache.has("https://app.test/__walk-shell__")).toBe(true);
  });

  it("a non-HTML warm answer is never cached as the shell", async () => {
    const harness = installScope();
    harness.fetchMock.mockResolvedValue(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }));
    const send = await messageListenerOf(harness);
    send({ data: { type: "WARM_WALK_SHELL", url: "https://app.test/walk/a" }, waitUntil: () => undefined });
    await flushAsync(20);
    expect(harness.cache.size).toBe(0);
  });
});
