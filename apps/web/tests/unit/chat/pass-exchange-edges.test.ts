/**
 * @vitest-environment jsdom
 *
 * SUT: the three-way verify verdict (`pass-exchange.ts`) — a refusal
 * (401/403) is the server's affirmative answer that no pass exists, so it
 * drops the warrant and exhausts probing; a transient failure (5xx or a
 * network throw) is no answer at all, so the warrant survives and probing
 * asks again once the server recovers.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { TURNSTILE_VERIFY_PATH } from "@animichi/contract/constants";
import { exchangeTurnstilePass, forgetTurnstilePass, probeTurnstilePass } from "../../../src/lib/turnstile/pass-exchange";
import { passWarranted, recordPassWarrant } from "../../../src/lib/turnstile/pass-warrant";

afterEach(() => {
  vi.unstubAllGlobals();
  forgetTurnstilePass();
});

function stubFetchStatus(status: number): void {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status }))));
}

function stubFetchThrow(): void {
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("offline"))));
}

describe("a refused probe vs a transient probe", () => {
  it("a 403 probe drops the warrant and never re-asks", async () => {
    recordPassWarrant();
    stubFetchStatus(403);
    expect(await probeTurnstilePass()).toBe(false);
    expect(passWarranted()).toBe(false);
    /* Exhausted: even with the warrant force-re-recorded, no network. */
    recordPassWarrant();
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))));
    expect(await probeTurnstilePass()).toBe(false);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("a 500 probe keeps the warrant and re-asks after recovery", async () => {
    recordPassWarrant();
    stubFetchStatus(500);
    expect(await probeTurnstilePass()).toBe(false);
    expect(passWarranted()).toBe(true);
    /* The server recovers: the next probe asks again and establishes. */
    stubFetchStatus(204);
    expect(await probeTurnstilePass()).toBe(true);
  });

  it("a network-thrown probe keeps the warrant and re-asks after recovery", async () => {
    recordPassWarrant();
    stubFetchThrow();
    expect(await probeTurnstilePass()).toBe(false);
    expect(passWarranted()).toBe(true);
    stubFetchStatus(204);
    expect(await probeTurnstilePass()).toBe(true);
  });
});

describe("a refused exchange vs a transient exchange", () => {
  it("a 500 exchange keeps the warrant an earlier life recorded", async () => {
    recordPassWarrant();
    stubFetchStatus(500);
    expect(await exchangeTurnstilePass("t", "")).toBe(false);
    expect(passWarranted()).toBe(true);
  });

  it("a network-thrown exchange keeps the warrant an earlier life recorded", async () => {
    recordPassWarrant();
    stubFetchThrow();
    expect(await exchangeTurnstilePass("t", "")).toBe(false);
    expect(passWarranted()).toBe(true);
  });

  it("a 403 exchange drops the warrant — the server affirmatively holds no pass", async () => {
    recordPassWarrant();
    stubFetchStatus(403);
    expect(await exchangeTurnstilePass("t", "")).toBe(false);
    expect(passWarranted()).toBe(false);
  });

  it("the verdict POST keeps its single in-flight shape across the split", async () => {
    const posted: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: unknown) => {
      posted.push(String(input));
      return Promise.resolve(new Response(null, { status: 500 }));
    }));
    expect(await exchangeTurnstilePass("t", "")).toBe(false);
    expect(posted.filter((url) => url === TURNSTILE_VERIFY_PATH)).toHaveLength(1);
  });
});
