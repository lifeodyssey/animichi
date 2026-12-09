import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createRemoteJWKSet, customFetch, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { FIXED_NOW, issuedToken, makeApp, post, testEnv } from "./migrate.worker.helpers";
import { recordingExecutor } from "./selected-executor-double";

// SUT: the migrator's identity gate (`mainController`) when GitHub's signing keys cannot be
// fetched. Not being able to fetch the keys is a transient outage: the caller is not unauthorised,
// so it is told to retry (503) and never to give up (403), and the request never reaches an apply.
// A key set that was fetched but does not vouch for the token stays an identity failure (403).

beforeAll(() => {
  vi.useFakeTimers({ now: FIXED_NOW, shouldAdvanceTime: true });
});
afterAll(() => {
  vi.useRealTimers();
});

const JWKS_URL = new URL("https://keys.invalid/jwks");
type KeyAnswer = () => Promise<Response>;

function remoteKeys(answer: KeyAnswer) {
  return createRemoteJWKSet(JWKS_URL, { [customFetch]: answer });
}

type RequestFor = (token: string) => Request;

const migrate: RequestFor = (token) => post({}, token);
const readCatalog: RequestFor = (token) =>
  new Request("https://migrator.test/catalog-schema", { headers: { authorization: `Bearer ${token}` } });
const preflight: RequestFor = (token) =>
  new Request("https://migrator.test/preflight", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}",
  });

async function requestWith(answer: KeyAnswer, requestFor: RequestFor = migrate) {
  const executor = recordingExecutor();
  const { app, token } = await makeApp({ verifier: undefined, jwks: remoteKeys(answer), selected: executor.selected });
  return { response: await app.request(requestFor(token), {}, testEnv()), executor };
}

const timeout = () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError"));
const unreachable = () => Promise.reject(new TypeError("fetch failed"));
const upstream502 = () => Promise.resolve(new Response("bad gateway", { status: 502 }));
const notAKeySet = () => Promise.resolve(Response.json({ keys: "not-a-list" }));

describe("signing keys cannot be fetched", () => {
  it.each([
    ["the fetch times out", timeout],
    ["the connection fails", unreachable],
    ["GitHub answers 5xx", upstream502],
    ["GitHub answers something that is not a key set", notAKeySet],
  ])("answers 503 and applies nothing when %s", async (_name, answer) => {
    const { response, executor } = await requestWith(answer);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "identity_unavailable",
      message: "Identity verification is temporarily unavailable. Retry shortly.",
    });
    expect(executor.calls).toEqual([]);
  });

  it("tells the caller nothing about where the keys come from or why they failed", async () => {
    const { response } = await requestWith(timeout);
    const body = await response.text();
    expect(body).not.toMatch(/jwks|github|githubusercontent|jose|keys\.invalid|timeout|timed out|TypeError/i);
  });

  it("answers 503 on the other authenticated routes too", async () => {
    const checked = await requestWith(timeout, preflight);
    const catalog = await requestWith(timeout, readCatalog);
    expect([checked.response.status, catalog.response.status]).toEqual([503, 503]);
  });
});

describe("signing keys were fetched but do not vouch for the token", () => {
  function keySetAnswer(jwk: JWK): KeyAnswer {
    return () => Promise.resolve(Response.json({ keys: [jwk] }));
  }

  it("answers 403 when the key set has no key with the token's id", async () => {
    const { publicKey } = await generateKeyPair("RS256", { extractable: true });
    const other = { ...(await exportJWK(publicKey)), kid: "some-other-key", alg: "RS256" } as JWK;
    const { response, executor } = await requestWith(keySetAnswer(other));
    expect(response.status).toBe(403);
    expect(executor.calls).toEqual([]);
  });

  it("answers 403 when the token's signature does not match the published key", async () => {
    const { publicKey } = await generateKeyPair("RS256", { extractable: true });
    const impostor = { ...(await exportJWK(publicKey)), kid: "migrator-test-key", alg: "RS256" } as JWK;
    const { response } = await requestWith(keySetAnswer(impostor));
    expect(response.status).toBe(403);
  });

  it("answers 403 for an identity that is wrong even though the keys are reachable", async () => {
    const { token, jwk } = await issuedToken({ repository: "attacker/other" });
    const keys = createRemoteJWKSet(JWKS_URL, { [customFetch]: () => Promise.resolve(Response.json({ keys: [jwk] })) });
    const { app } = await makeApp({ verifier: undefined, jwks: keys });
    const response = await app.request(post({}, token), {}, testEnv());
    expect(response.status).toBe(403);
  });
});

describe("a request that cannot be verified without keys never causes a key fetch", () => {
  async function unsignedByRs256(): Promise<string> {
    return new SignJWT({}).setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode("shared-secret-of-32-bytes-or-so!"));
  }

  it("answers 401 for a request with no token", async () => {
    const fetched = vi.fn(timeout);
    const { app } = await makeApp({ verifier: undefined, jwks: remoteKeys(fetched) });
    const response = await app.request(post({}, ""), {}, testEnv());
    expect([response.status, fetched.mock.calls.length]).toEqual([401, 0]);
  });

  it.each([
    ["a bearer that is not a JWT", () => Promise.resolve("not-a-jwt")],
    ["a token signed with an algorithm the gate does not accept", unsignedByRs256],
  ])("answers 403 for %s", async (_name, tokenOf) => {
    const fetched = vi.fn(timeout);
    const { app } = await makeApp({ verifier: undefined, jwks: remoteKeys(fetched) });
    const response = await app.request(post({}, await tokenOf()), {}, testEnv());
    expect([response.status, fetched.mock.calls.length]).toEqual([403, 0]);
  });

  it("answers 403 for another environment's token when the keys are reachable", async () => {
    const { token, jwk } = await issuedToken({ environment: "production", sub: "x" });
    const keys = remoteKeys(() => Promise.resolve(Response.json({ keys: [jwk] })));
    const { app } = await makeApp({ verifier: undefined, jwks: keys });
    const response = await app.request(post({}, token), {}, testEnv());
    expect(response.status).toBe(403);
  });
});
