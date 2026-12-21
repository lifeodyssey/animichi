/**
 * SUT: `public/sw.js` — the network-first navigation shell (Devin review r6
 * finding 4): `/walk/*` navigations must join `/anime/*` in the offline
 * fallback so a field-walk reload boots the shell and the walk's own
 * route-keyed snapshot decides what the walker sees, while API and user-data
 * responses NEVER enter the cache. The classic script registers listeners on
 * a fabricated global scope; each test drives the fetch listener directly.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FetchListener = (event: { request: Request; respondWith: (response: Promise<Response>) => void; waitUntil: (task: Promise<unknown>) => void }) => void;

interface SwHarness {
  readonly listeners: Map<string, FetchListener>;
  readonly cache: Map<string, Response>;
  readonly fetchMock: ReturnType<typeof vi.fn>;
}

function installScope(): SwHarness {
  const listeners = new Map<string, FetchListener>();
  const cache = new Map<string, Response>();
  const fetchMock = vi.fn();
  const keyOf = (request: Request | string): string => typeof request === "string" ? request : request.url;
  const cacheObject = {
    put: (request: Request, response: Response) => { cache.set(keyOf(request), response); return Promise.resolve(); },
    match: (request: Request | string) => Promise.resolve(cache.get(keyOf(request))),
  };
  vi.stubGlobal("addEventListener", (type: string, listener: FetchListener) => { listeners.set(type, listener); });
  vi.stubGlobal("skipWaiting", () => undefined);
  vi.stubGlobal("clients", { claim: () => Promise.resolve() });
  vi.stubGlobal("caches", { open: () => Promise.resolve(cacheObject) });
  vi.stubGlobal("fetch", fetchMock);
  return { listeners, cache, fetchMock };
}

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllGlobals(); });

/* Node's undici Request forbids constructor mode "navigate" (only real
 * browser navigations carry it) — define it onto a plain request instead. */
function navigationRequest(url: string): Request {
  const request = new Request(url);
  Object.defineProperty(request, "mode", { value: "navigate" });
  return request;
}

async function answer(harness: SwHarness, url: string): Promise<Response | undefined> {
  await import("../../public/sw.js");
  const listener = harness.listeners.get("fetch");
  if (listener === undefined) throw new Error("no fetch listener");
  let responsePromise: Promise<Response> | undefined;
  const respondWith = (promise: Promise<Response>): void => { responsePromise = promise; };
  listener({ request: navigationRequest(url), respondWith, waitUntil: () => undefined });
  return responsePromise;
}

function networkOk(body = "<html>shell</html>"): Response {
  return new Response(body, { status: 200, headers: { "Content-Type": "text/html" } });
}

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
    for (let round = 0; round < 20; round += 1) await Promise.resolve();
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
