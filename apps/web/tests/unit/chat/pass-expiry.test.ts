/**
 * @vitest-environment jsdom
 *
 * SUT: the bounded pass memory — the server cookie dies with
 * `TURNSTILE_WINDOW_MS`, so the client memory is a timestamp, not a
 * boolean. A same-document SPA re-entry past the window must re-exchange
 * the fresh token instead of riding a dead pass, and an explicit
 * Turnstile 403 refusal must wipe the cache mid-TTL so the retry solves
 * fresh instead of 403ing forever. Zero real sleeps: the injectable
 * clock drives every boundary.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { TURNSTILE_HEADER, TURNSTILE_VERIFY_PATH } from "@animichi/contract/constants";
import {
  PASS_CACHE_TTL_MS, PROBE_PASS_CACHE_TTL_MS, exchangeTurnstilePass, forgetTurnstilePass,
  overridePassClock, probeTurnstilePass, turnstilePassEstablished,
} from "../../../src/lib/turnstile/pass-exchange";
import { recordPassWarrant, passWarranted } from "../../../src/lib/turnstile/pass-warrant";
import { currentTurnstileToken, rememberTurnstileToken } from "../../../src/lib/turnstile/token-store";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { SESSION, flushMicrotasks, pathOf, quietBaseline } from "../platform/agent-lane-fixture";

let now = 1_000_000;
function settle204(): void {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))));
}

afterEach(() => {
  forgetTurnstilePass();
  vi.unstubAllGlobals();
  now = 1_000_000;
});

describe("the exchange-established pass expires", () => {
  it("an exchange past the TTL re-posts the fresh token instead of riding the dead pass", async () => {
    overridePassClock(() => now);
    settle204();
    expect(await exchangeTurnstilePass("tok-1", "")).toBe(true);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    /* Unmount/remount analogue: the widget solves fresh, the clock has
     * crossed the window — the memory must be dead. */
    now += PASS_CACHE_TTL_MS + 1;
    expect(turnstilePassEstablished()).toBe(false);
    expect(await exchangeTurnstilePass("tok-2", "")).toBe(true);
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls).toHaveLength(2);
    const second = new Headers(calls[1]?.[1]?.headers).get(TURNSTILE_HEADER);
    expect(second).toBe("tok-2");
  });

  it("within the TTL the exchange still short-circuits — the pass is alive", async () => {
    overridePassClock(() => now);
    settle204();
    expect(await exchangeTurnstilePass("tok-1", "")).toBe(true);
    now += PASS_CACHE_TTL_MS - 1;
    expect(await exchangeTurnstilePass("tok-2", "")).toBe(true);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });
});

describe("the probe-established pass expires sooner", () => {
  it("a probe past its halved TTL no longer answers established", async () => {
    overridePassClock(() => now);
    recordPassWarrant();
    settle204();
    expect(await probeTurnstilePass()).toBe(true);
    expect(turnstilePassEstablished()).toBe(true);
    now += PROBE_PASS_CACHE_TTL_MS + 1;
    expect(turnstilePassEstablished()).toBe(false);
    /* And the expired probe pass lets a fresh exchange actually travel. */
    expect(await exchangeTurnstilePass("fresh", "")).toBe(true);
    expect(vi.mocked(fetch).mock.calls.some((call) => new Headers(call[1]?.headers).get(TURNSTILE_HEADER) === "fresh")).toBe(true);
  });
});

describe("a Turnstile 403 on the history GET wipes the pass too", () => {
  it("turnstile_required clears pass, warrant AND token — the refusal is the whole chain's death", async () => {
    overridePassClock(() => now);
    settle204();
    expect(await exchangeTurnstilePass("tok-1", "")).toBe(true);
    rememberTurnstileToken("fresh-token");
    expect(turnstilePassEstablished()).toBe(true);
    expect(passWarranted()).toBe(true);
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      if (pathOf(input).includes("/v1/conversations/")) {
        return Promise.resolve(Response.json({ error: { code: "turnstile_required", message: "prove again" } }, { status: 403 }));
      }
      return quietBaseline({})(input);
    }));
    const gateway = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", chatMode: "agent", chatHeaders: () => ({}) });
    const readHistory = gateway.readConversationHistory?.bind(gateway);
    if (readHistory === undefined) throw new Error("history lane missing");
    await expect(readHistory(SESSION)).rejects.toThrow();
    /* Mid-TTL, with a fresh token held: everything dies because the
     * server's refusal indicts the whole credential chain. */
    expect(turnstilePassEstablished()).toBe(false);
    expect(passWarranted()).toBe(false);
    expect(currentTurnstileToken()).toBeUndefined();
  });

  it("session_not_owned leaves the pass, warrant and token completely untouched", async () => {
    overridePassClock(() => now);
    settle204();
    expect(await exchangeTurnstilePass("tok-1", "")).toBe(true);
    rememberTurnstileToken("fresh-token");
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      if (pathOf(input).includes("/v1/conversations/")) {
        return Promise.resolve(Response.json({ error: { code: "session_not_owned", message: "not yours" } }, { status: 403 }));
      }
      return quietBaseline({})(input);
    }));
    const gateway = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", chatMode: "agent", chatHeaders: () => ({}) });
    const readHistory = gateway.readConversationHistory?.bind(gateway);
    if (readHistory === undefined) throw new Error("history lane missing");
    await expect(readHistory(SESSION)).rejects.toThrow();
    /* Ownership is not the pass's business: nothing about the credential
     * chain changes for a conversation the visitor never owned. */
    expect(turnstilePassEstablished()).toBe(true);
    expect(passWarranted()).toBe(true);
    expect(currentTurnstileToken()).toBe("fresh-token");
  });
});

describe("an explicit Turnstile refusal wipes the pass mid-TTL", () => {
  it("a 403 turnstile_failed answer drops the cached pass AND the warrant", async () => {
    overridePassClock(() => now);
    settle204();
    expect(await exchangeTurnstilePass("tok-1", "")).toBe(true);
    expect(turnstilePassEstablished()).toBe(true);
    expect(passWarranted()).toBe(true);
    /* The clock is still inside the window — nothing natural expires. */
    now += 1_000;
    vi.unstubAllGlobals();
    const refusal = Response.json({ error: { code: "turnstile_failed", message: "spent" } }, { status: 403 });
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const path = pathOf(input);
      if (path === "/v1/chat") return Promise.resolve(refusal.clone());
      if (path === TURNSTILE_VERIFY_PATH) return Promise.resolve(new Response(null, { status: 204 }));
      return quietBaseline({})(input);
    }));
    const gateway = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", chatMode: "agent", chatHeaders: () => ({}) });
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("uji?");
    await flushMicrotasks();
    /* The refusal is the server's affirmative answer that NOTHING carries
     * this visitor: the pass cache and its warrant die mid-TTL, so the
     * next solve re-exchanges instead of looping the same 403 forever. */
    expect(turnstilePassEstablished()).toBe(false);
    expect(passWarranted()).toBe(false);
    transport.close();
  });
});
