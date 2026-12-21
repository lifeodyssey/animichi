/**
 * @vitest-environment jsdom
 *
 * SUT: `src/lib/walk/walk-auth-headers.ts` — the walk's lazy bearer
 * resolution (Devin review r6 finding 3): signed-in sync must carry the
 * account's `Authorization: Bearer` so the edge binds the device owner row
 * to the account (a second device of the same account syncs cleanly),
 * while a signed-out walker keeps the guest-token-only posture with an
 * empty header set.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { clearAuthToken } from "../../../src/lib/auth/auth-session";
import { walkAuthHeaders } from "../../../src/lib/walk/walk-auth-headers";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";

vi.mock("../../../src/lib/auth/neon-auth", () => ({
  fetchAuthToken: vi.fn(() => {
    const payload = Buffer.from(JSON.stringify({ exp: 1_900_000_000 })).toString("base64url");
    return Promise.resolve(`hdr.${payload}.sig`);
  }),
  redeemAuthToken: vi.fn(() => Promise.resolve({ token: "hdr.x.sig" })),
}));

beforeEach(() => { clearAuthToken(); });

describe("walkAuthHeaders", () => {
  it("signed in resolves the account bearer for the sync wire", async () => {
    const headers = await walkAuthHeaders();
    expect(headers.Authorization).toMatch(/^Bearer hdr\./u);
  });

  it("the gateway stamps the bearer on a check-in sync request", async () => {
    const seen: string[] = [];
    const fetchImpl = (input: RequestInfo | URL): Promise<Response> => {
      void input;
      return Promise.resolve(new Response(JSON.stringify({ results: [] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    };
    const observing = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      seen.push(new Headers(init?.headers).get("Authorization") ?? "");
      return fetchImpl(input);
    };
    const gateway = createEdgeHttpWorkbenchGateway({ headers: walkAuthHeaders, fetchImpl: observing });
    await gateway.syncCheckInOutbox({ deviceId: "walk-device:test", entries: [] });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^Bearer hdr\./u);
  });

  it("guest replay keeps working when the bearer is absent", async () => {
    vi.resetModules();
    vi.doMock("../../../src/lib/auth/neon-auth", () => ({
      fetchAuthToken: vi.fn(() => Promise.resolve(undefined)),
      redeemAuthToken: vi.fn(() => Promise.resolve({ error: { message: "no session" } })),
    }));
    const fresh = await import("../../../src/lib/auth/auth-session");
    fresh.clearAuthToken();
    const headers = await fresh.authHeaders();
    expect(headers).toEqual({});
  });
});
