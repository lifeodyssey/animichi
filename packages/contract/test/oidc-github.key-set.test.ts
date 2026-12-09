import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { errors, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { GITHUB_OIDC_ISSUER, createGitHubOidcVerifier } from "../src/oidc-github";
import { AUDIENCE, FIXED_NOW, claims, stagingPolicy } from "./oidc-github.helpers";

// SUT: `createGitHubOidcVerifier`, on the question "was a signing key set obtained at all?".
// A key lookup that throws for any reason other than "the keys do not fit this token" says nothing
// about the caller, so the result is flagged `keysUnavailable` — and is still never `ok`.

beforeAll(() => {
  vi.useFakeTimers({ now: FIXED_NOW, shouldAdvanceTime: true });
});
afterAll(() => {
  vi.useRealTimers();
});

async function signedToken(): Promise<string> {
  const { privateKey } = await generateKeyPair("RS256", { extractable: true });
  return new SignJWT(claims())
    .setProtectedHeader({ alg: "RS256", kid: "oidc-test-key", typ: "JWT" })
    .setIssuer(GITHUB_OIDC_ISSUER)
    .setAudience(AUDIENCE)
    .setExpirationTime("5m")
    .sign(privateKey);
}

function lookupThrowing(error: Error): JWTVerifyGetKey {
  return () => Promise.reject(error);
}

async function verifyWith(lookup: JWTVerifyGetKey, token?: string) {
  return createGitHubOidcVerifier(stagingPolicy(), lookup).verify(token ?? (await signedToken()));
}

describe("a key lookup that obtains no key set", () => {
  it.each([
    ["a timeout", new errors.JWKSTimeout()],
    ["a network failure", new TypeError("fetch failed")],
    ["an unusable answer", new errors.JOSEError("Expected 200 OK from the JSON Web Key Set HTTP response")],
  ])("is unavailable, not rejected, after %s", async (_name, thrown) => {
    const result = await verifyWith(lookupThrowing(thrown));
    expect(result).toMatchObject({ ok: false, keysUnavailable: true });
  });

  it("names what failed in the reason without carrying the thrown message", async () => {
    const result = await verifyWith(lookupThrowing(new TypeError("secret detail from the network")));
    expect(result).toEqual({ ok: false, reason: "OIDC signing keys unavailable (TypeError)", keysUnavailable: true });
  });
});

describe("a key lookup that obtained keys which do not fit the token", () => {
  it.each([
    ["no key matches", new errors.JWKSNoMatchingKey()],
    ["several keys match", new errors.JWKSMultipleMatchingKeys()],
    ["no key matches, reported by another copy of jose", Object.assign(new Error("x"), { code: "ERR_JWKS_NO_MATCHING_KEY" })],
  ])("stays a rejection when %s", async (_name, thrown) => {
    const result = await verifyWith(lookupThrowing(thrown));
    expect(result).toEqual({ ok: false, reason: "OIDC token failed signature, claim or expiry validation" });
  });

  it("stays a rejection for a token that is not a JWT, before any key lookup", async () => {
    const result = await verifyWith(lookupThrowing(new TypeError("fetch failed")), "not-a-jwt");
    expect(result).toEqual({ ok: false, reason: "OIDC token failed signature, claim or expiry validation" });
  });
});
