/**
 * The fabricated service-worker scope `public/sw.js` unit tests drive: the
 * classic script registers its listeners on globalThis, so the harness stubs
 * the worker surface (events, caches, location, fetch) and hands tests the
 * listener map, the observable cache and the fetch mock.
 */

import { vi } from "vitest";

export type SwFetchListener = (event: { request: Request; respondWith: (response: Promise<Response>) => void; waitUntil: (task: Promise<unknown>) => void }) => void;

export interface SwHarness {
  readonly listeners: Map<string, SwFetchListener>;
  readonly cache: Map<string, Response>;
  readonly fetchMock: ReturnType<typeof vi.fn>;
}

export function installScope(): SwHarness {
  const listeners = new Map<string, SwFetchListener>();
  const cache = new Map<string, Response>();
  const fetchMock = vi.fn();
  const keyOf = (request: Request | string): string => typeof request === "string" ? request : request.url;
  const cacheObject = {
    put: (request: Request, response: Response) => { cache.set(keyOf(request), response); return Promise.resolve(); },
    match: (request: Request | string) => Promise.resolve(cache.get(keyOf(request))),
  };
  vi.stubGlobal("addEventListener", (type: string, listener: SwFetchListener) => { listeners.set(type, listener); });
  vi.stubGlobal("skipWaiting", () => undefined);
  vi.stubGlobal("clients", { claim: () => Promise.resolve() });
  vi.stubGlobal("location", { origin: "https://app.test" });
  vi.stubGlobal("caches", { open: () => Promise.resolve(cacheObject) });
  vi.stubGlobal("fetch", fetchMock);
  return { listeners, cache, fetchMock };
}

/* Node's undici Request forbids constructor mode "navigate" (only real
 * browser navigations carry it) — define it onto a plain request instead. */
function navigationRequest(url: string): Request {
  const request = new Request(url);
  Object.defineProperty(request, "mode", { value: "navigate" });
  return request;
}

/** Drive one navigation through the worker's fetch listener, answering the respondWith promise. */
export async function answer(harness: SwHarness, url: string): Promise<Response | undefined> {
  await import("../../public/sw.js");
  const listener = harness.listeners.get("fetch");
  if (listener === undefined) throw new Error("no fetch listener");
  let responsePromise: Promise<Response> | undefined;
  const respondWith = (promise: Promise<Response>): void => { responsePromise = promise; };
  listener({ request: navigationRequest(url), respondWith, waitUntil: () => undefined });
  return responsePromise;
}

export function networkOk(body = "<html>shell</html>"): Response {
  return new Response(body, { status: 200, headers: { "Content-Type": "text/html" } });
}

export type SwMessageSender = (event: { data: { type: string; url: string }; origin?: string; waitUntil?: (task: Promise<unknown>) => void }) => void;

/** The registered message listener, typed as the sender tests invoke. */
export async function messageListenerOf(harness: SwHarness): Promise<SwMessageSender> {
  await import("../../public/sw.js");
  const listener = harness.listeners.get("message");
  if (listener === undefined) throw new Error("no message listener");
  return listener as unknown as SwMessageSender;
}
