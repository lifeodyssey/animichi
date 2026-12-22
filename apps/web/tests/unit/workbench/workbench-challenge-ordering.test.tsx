/**
 * @vitest-environment jsdom
 *
 * SUT: the real `WorkbenchChallenge` solve ordering — the widget's
 * `onSuccess` must arm the pass exchange BEFORE the token store wakes
 * anything, because a synchronous consumer of the token notification (or
 * a waiter released by it) must never observe the single-use token in a
 * state where the verify POST has not already started spending it. This
 * test drives the real rendered component: no extracted seam, no copy of
 * the ordering logic — the production `solvedChallenge` itself fires.
 */

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TURNSTILE_HEADER, TURNSTILE_VERIFY_PATH } from "@animichi/contract/constants";
import { forgetTurnstilePass } from "../../../src/lib/turnstile/pass-exchange";
import { clearTurnstileToken, onTurnstileToken } from "../../../src/lib/turnstile/token-store";
import { sessionHeaders } from "../../../src/features/chat/session-headers";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../../src/lib/runtime-config/runtime-config";
import { WorkbenchChallenge } from "../../../src/components/workbench/WorkbenchChallenge";
import { installTurnstileSdk } from "../turnstile/turnstile-sdk-fixture";

const { authHeaders } = vi.hoisted(() => ({ authHeaders: vi.fn().mockResolvedValue({}) }));
vi.mock("../../../src/lib/auth/auth-session", () => ({ authHeaders }));

const SITE_KEY = "0x4AAAAAAAsitekey24chars";
const SIGNED_OUT = { status: "signed_out" } as const;

beforeEach(() => {
  clearTurnstileToken();
  vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: SITE_KEY });
});

afterEach(() => {
  forgetTurnstilePass();
  cleanup();
  window.turnstile = undefined;
  window.onAnimichiTurnstile = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the real component's solve ordering", () => {
  it("verify POST is in flight before the token wakes the genuinely parked waiter", async () => {
    installTurnstileSdk();
    render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(window.onAnimichiTurnstile).toBeTypeOf("function"); });
    /* The verify POST is held open by a deferred gate so the whole wake
     * chain resolves while the exchange is still traveling — the exact
     * production window. */
    let releaseVerify: (response: Response) => void = () => undefined;
    const verifyGate = new Promise<Response>((done) => { releaseVerify = done; });
    const posted: string[] = [];
    let verifyInFlightWhenWoken = false;
    vi.stubGlobal("fetch", vi.fn((input: unknown) => {
      posted.push(String(input));
      return verifyGate;
    }));
    /* Park the request genuinely: sixty microtask turns must leave it
     * unresolved, or it never reached the token wait at all. */
    let settled = false;
    const pending = sessionHeaders({ sessionId: "s-1" }).then((headers) => { settled = true; return headers; });
    for (let index = 0; index < 60; index += 1) await Promise.resolve();
    expect(settled).toBe(false);
    /* The ordering probe: a synchronous consumer of the token wake must
     * ALREADY observe the verify POST in flight. Reversing the two lines
     * in `solvedChallenge` turns this false — the test is differential
     * against exactly the ordering it pins. */
    const stopListening = onTurnstileToken(() => {
      verifyInFlightWhenWoken = posted.includes(TURNSTILE_VERIFY_PATH);
    });
    const solve = window.onAnimichiTurnstile;
    if (solve === undefined) throw new Error("the mounted widget never bound its solve callback");
    await act(async () => { solve("real-widget-token"); await Promise.resolve(); });
    stopListening();
    releaseVerify(new Response(null, { status: 204 }));
    const headers = await pending;
    expect(verifyInFlightWhenWoken).toBe(true);
    expect(posted.filter((url) => url === TURNSTILE_VERIFY_PATH)).toHaveLength(1);
    expect(headers).not.toHaveProperty(TURNSTILE_HEADER);
    expect(headers).toEqual({ "x-session-id": "s-1" });
  });
});
