/**
 * @vitest-environment jsdom
 */
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { isRouteSignedInAndOwned } from "../../../src/features/bangumi-directory/route-access";
import { registerDirectorySw } from "../../../src/features/bangumi-directory/register-sw";
import { server } from "../../msw/node";
import {
  usersSavedRoutesAllStagesHandler,
  usersSavedRoutesOutageHandler,
  usersSavedRoutesUnauthorizedHandler,
  savedRoute,
} from "../../msw/users";

function queryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

describe("isRouteSignedInAndOwned — the access probe", () => {
  it("an owned route answers signed-in", async () => {
    server.use(usersSavedRoutesAllStagesHandler);
    expect(await isRouteSignedInAndOwned(queryClient(), savedRoute.id)).toBe(true);
  });

  it("a refusal for want of a signed-in account is the sign-in wall, not an error", async () => {
    server.use(usersSavedRoutesUnauthorizedHandler);
    expect(await isRouteSignedInAndOwned(queryClient(), savedRoute.id)).toBe(false);
  });

  it("an unknown route id is the router's 404, never the wall and never a blank page", async () => {
    server.use(usersSavedRoutesAllStagesHandler);
    await expect(isRouteSignedInAndOwned(queryClient(), "99999999-9999-4999-8999-999999999999")).rejects.toThrow();
  });
});

describe("registerDirectorySw", () => {
  it("registers the service worker where the platform offers one", () => {
    const calls: string[] = [];
    registerDirectorySw({ serviceWorker: { register: (url: string) => { calls.push(url); return Promise.resolve(); } } }, false);
    expect(calls).toEqual(["/sw.js"]);
  });

  it("a platform without serviceWorker registers nothing and never throws", () => {
    expect(() => { registerDirectorySw({}, false); }).not.toThrow();
  });

  it("the offline dev mock never lets /sw.js replace the MSW worker", () => {
    const calls: string[] = [];
    registerDirectorySw({ serviceWorker: { register: (url: string) => { calls.push(url); return Promise.resolve(); } } }, true);
    expect(calls).toEqual([]);
  });
});

describe("isRouteSignedInAndOwned — the dev-mock tab rule", () => {
  it("a dev-mock tab without a token is the wall before any network is spent", async () => {
    expect(await isRouteSignedInAndOwned(queryClient(), savedRoute.id, true)).toBe(false);
  });
});

describe("isRouteSignedInAndOwned — the non-auth failure path", () => {
  it("a server outage rethrows to the error page — it is neither the wall nor swallowed", async () => {
    server.use(usersSavedRoutesOutageHandler(() => undefined));
    await expect(isRouteSignedInAndOwned(queryClient(), savedRoute.id)).rejects.toThrow();
  });
});
