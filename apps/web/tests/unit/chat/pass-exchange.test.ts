/**
 * @vitest-environment jsdom
 *
 * The durable anonymous pass exchange (item 5B): the single-use token is
 * spent at `/v1/turnstile/verify` exactly once, `credentials: "include"` so
 * the HttpOnly `turnstile_pass` cookie lands, the spent token is dropped
 * only after success, and an established pass short-circuits the header
 * wait so no send stalls on a token that no longer exists.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { TURNSTILE_HEADER, TURNSTILE_VERIFY_PATH } from "@animichi/contract/constants";
import { exchangeTurnstilePass, forgetTurnstilePass, probeTurnstilePass, turnstilePassEstablished } from "../../../src/lib/turnstile/pass-exchange";
import { passWarranted, recordPassWarrant } from "../../../src/lib/turnstile/pass-warrant";
import { currentTurnstileToken, rememberTurnstileToken } from "../../../src/lib/turnstile/token-store";
import { sessionHeaders } from "../../../src/features/chat/session-headers";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../../src/lib/runtime-config/runtime-config";

const { authHeaders } = vi.hoisted(() => ({ authHeaders: vi.fn().mockResolvedValue({}) }));
vi.mock("../../../src/lib/auth/auth-session", () => ({ authHeaders }));

const SITE_KEY = "0x4AAAAAAAsitekey24chars";

afterEach(() => {
  vi.unstubAllGlobals();
  forgetTurnstilePass();
  authHeaders.mockReset().mockResolvedValue({});
});

describe("the pass exchange", () => {
  it("posts the token with credentials and drops it only after success", async () => {
    rememberTurnstileToken("single-use");
    const fetchMock = vi.fn((input: unknown, init?: RequestInit) => {
      expect(String(input)).toBe(TURNSTILE_VERIFY_PATH);
      expect(init?.method).toBe("POST");
      expect(init?.credentials).toBe("include");
      expect(new Headers(init?.headers).get(TURNSTILE_HEADER)).toBe("single-use");
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(await exchangeTurnstilePass("single-use", "")).toBe(true);
    expect(turnstilePassEstablished()).toBe(true);
    expect(currentTurnstileToken()).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a refused verify keeps the token and never establishes the pass", async () => {
    rememberTurnstileToken("single-use");
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 403 }))));
    expect(await exchangeTurnstilePass("single-use", "")).toBe(false);
    expect(turnstilePassEstablished()).toBe(false);
    expect(currentTurnstileToken()).toBe("single-use");
  });

  it("an unreachable verify keeps the token — the visitor's last credential", async () => {
    rememberTurnstileToken("single-use");
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("network down"))));
    expect(await exchangeTurnstilePass("single-use", "")).toBe(false);
    expect(turnstilePassEstablished()).toBe(false);
    expect(currentTurnstileToken()).toBe("single-use");
  });

  it("forgetting the pass re-arms the token wait", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))));
    await exchangeTurnstilePass("t", "");
    expect(turnstilePassEstablished()).toBe(true);
    forgetTurnstilePass();
    expect(turnstilePassEstablished()).toBe(false);
  });
});

describe("the reload's pass probe", () => {
  it("a successful exchange records the warrant the probe requires", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))));
    /* No exchange yet means NO warrant: the probe must not fire — an
     * anonymous-off deployment answers the bare POST a refusal, and
     * transports that never minted a pass never pay for the question. */
    const { probeTurnstilePass } = await import("../../../src/lib/turnstile/pass-exchange");
    expect(await probeTurnstilePass()).toBe(false);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    await exchangeTurnstilePass("t", "");
    /* The reload seam: the module memory dies with the page while the
     * warrant and the cookie survive — re-armed here by forgetting the
     * memory and restoring the warrant, exactly the reload's state. */
    forgetTurnstilePass();
    expect(turnstilePassEstablished()).toBe(false);
    globalThis.sessionStorage.setItem("animichi.turnstilePassWarrant", "1");
    vi.mocked(fetch).mockClear();
    expect(await probeTurnstilePass()).toBe(true);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    expect(turnstilePassEstablished()).toBe(true);
  });

  it("a negative probe exhausts — no second POST in the same process", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))));
    await exchangeTurnstilePass("t", "");
    forgetTurnstilePass();
    /* The same reload state, but the server answers the probe NEGATIVELY:
     * the pass expired server-side. The negative is cached for the process
     * — probing every turn would tax transports that never hold a pass. */
    globalThis.sessionStorage.setItem("animichi.turnstilePassWarrant", "1");
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(new Response(null, { status: 403 })));
    const { probeTurnstilePass } = await import("../../../src/lib/turnstile/pass-exchange");
    expect(await probeTurnstilePass()).toBe(false);
    const calls = vi.mocked(fetch).mock.calls.length;
    expect(await probeTurnstilePass()).toBe(false);
    expect(vi.mocked(fetch).mock.calls.length).toBe(calls);
  });
});

describe("the warrant adapter itself", () => {
  it("records, reads and clears the warrant through the throwing-store fallbacks", async () => {
    const { passWarranted, recordPassWarrant, clearPassWarrant } = await import("../../../src/lib/turnstile/pass-warrant");
    expect(passWarranted()).toBe(false);
    recordPassWarrant();
    expect(passWarranted()).toBe(true);
    clearPassWarrant();
    expect(passWarranted()).toBe(false);
    /* A store whose accessors throw (privacy-hardened browsers) degrades
     * every operation to a no-op instead of breaking the page: read false,
     * write and clear silent. */
    const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get: () => { throw new Error("denied"); } });
    expect(passWarranted()).toBe(false);
    recordPassWarrant();
    clearPassWarrant();
    if (original !== undefined) Object.defineProperty(globalThis, "sessionStorage", original);
  });
});

describe("the parked waiter's solve race", () => {
  it("a request genuinely parked before the solve never carries the token the exchange is spending", async () => {
    /* The blocker, proven parked: `sessionHeaders` must demonstrably be
     * waiting inside `awaitTurnstileToken` — unresolved after every
     * microtask has run — before the solve fires, or the test proves
     * nothing about the wake's race. */
    vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: SITE_KEY });
    let releaseVerify: (response: Response) => void = () => undefined;
    const verifyGate = new Promise<Response>((done) => { releaseVerify = done; });
    const posted: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: unknown) => {
      posted.push(String(input));
      return verifyGate;
    }));
    let settled = false;
    const pending = sessionHeaders({ sessionId: "s-1" }).then((headers) => { settled = true; return headers; });
    for (let index = 0; index < 60; index += 1) await Promise.resolve();
    /* The parking proof: sixty microtask turns in, the headers promise is
     * still unsettled — it can only be parked in the token wait. */
    expect(settled).toBe(false);
    const exchanged = exchangeTurnstilePass("raced-token", "");
    rememberTurnstileToken("raced-token");
    releaseVerify(new Response(null, { status: 204 }));
    await exchanged;
    const headers = await pending;
    expect(posted.filter((url) => url === TURNSTILE_VERIFY_PATH)).toHaveLength(1);
    expect(headers).not.toHaveProperty("cf-turnstile-response");
    expect(headers).toEqual({ "x-session-id": "s-1" });
  });
});

describe("the refused probe drops the warrant", () => {
  it("a 403 probe clears the sessionStorage warrant so no reload re-fires it", async () => {
    recordPassWarrant();
    expect(passWarranted()).toBe(true);
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 403 }))));
    expect(await probeTurnstilePass()).toBe(false);
    expect(passWarranted()).toBe(false);
  });

  it("a refused exchange drops the warrant an earlier life recorded", async () => {
    recordPassWarrant();
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 403 }))));
    expect(await exchangeTurnstilePass("t", "")).toBe(false);
    expect(passWarranted()).toBe(false);
  });
});

describe("the established pass in the header lane", () => {
  it("the pass short-circuits the token wait — zero turnstile headers", async () => {
    vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: SITE_KEY });
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))));
    await exchangeTurnstilePass("t", "");
    /* The widget is armed but holds NO token: without the short-circuit
     * this send would stall for the full timeout — an established pass
     * answers immediately with no header at all (the cookie rides). */
    const headers = await sessionHeaders({ sessionId: "s-1" });
    expect(headers).toEqual({ "x-session-id": "s-1" });
  });

  it("an authenticated caller never consults the pass", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))));
    await exchangeTurnstilePass("t", "");
    authHeaders.mockResolvedValue({ Authorization: "Bearer jwt" });
    const headers = await sessionHeaders();
    expect(headers.Authorization).toBe("Bearer jwt");
  });
});
