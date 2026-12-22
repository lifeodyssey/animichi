import test from "node:test";
import assert from "node:assert/strict";
import { TURNSTILE_WINDOW_MS } from "@animichi/contract/constants";
import { hmacHex } from "../src/identity/cookie-signature.ts";
import { issueTurnstilePass, provenIdentity } from "../src/identity/turnstile-pass.ts";

const ID = "anon_0123456789abcdef0123456789abcdef";
const OTHER = "anon_fedcba9876543210fedcba9876543210";
const SECRET = "fixed-test-hmac-key-0000000000000000";
const NOW = Date.UTC(2026, 7, 24, 1, 0, 0);

function request(cookie: string): Request {
  return new Request("https://animichi.test/v1/chat", { headers: { Cookie: cookie.split(";")[0] ?? "" } });
}

function replacePass(cookie: string, transform: (value: string) => string): string {
  return cookie.replace(/turnstile_pass=([^;]+)/, (_, value: string) => `turnstile_pass=${transform(value)}`);
}

void test("a signed pass proves exactly its embedded identity inside the window", async () => {
  const cookie = await issueTurnstilePass(ID, SECRET, NOW);
  assert.equal(await provenIdentity(request(cookie), SECRET, NOW + 1), ID);
});

void test("the embedded identity answers whoever presents it — the proof is self-describing", async () => {
  /* The reload-order race: the browser's jar may carry an `aid` that drifted
   * from the pass. The pass still proves what it was signed over, so the
   * entry can heal the drift instead of rejecting the visitor forever. */
  const cookie = await issueTurnstilePass(ID, SECRET, NOW);
  const foreign = new Request("https://animichi.test/v1/chat", {
    headers: { Cookie: `aid=ffffffffffffffffffffffffffffffff.deadbeef; ${cookie.split(";")[0] ?? ""}` },
  });
  assert.equal(await provenIdentity(foreign, SECRET, NOW + 1), ID);
});

void test("a pass re-pointed at another identity fails — the binding holds", async () => {
  const cookie = await issueTurnstilePass(ID, SECRET, NOW);
  const repointed = replacePass(cookie, (value) => value.replace(ID, OTHER));
  assert.equal(await provenIdentity(request(repointed), SECRET, NOW + 1), null);
});

void test("a tampered pass fails closed", async () => {
  const cookie = await issueTurnstilePass(ID, SECRET, NOW);
  const tampered = cookie.replace(/turnstile_pass=([^;]+)/, "turnstile_pass=$1x");
  assert.equal(await provenIdentity(request(tampered), SECRET, NOW + 1), null);
});

void test("an expired pass fails closed", async () => {
  const cookie = await issueTurnstilePass(ID, SECRET, NOW);
  assert.equal(await provenIdentity(request(cookie), SECRET, NOW + TURNSTILE_WINDOW_MS), null);
});

void test("a pass with an extra segment fails closed", async () => {
  const cookie = await issueTurnstilePass(ID, SECRET, NOW);
  const malformed = replacePass(cookie, (value) => `${value}.ignored`);
  assert.equal(await provenIdentity(request(malformed), SECRET, NOW + 1), null);
});

void test("a pass with a malformed signature fails closed", async () => {
  const cookie = await issueTurnstilePass(ID, SECRET, NOW);
  const malformed = replacePass(cookie, (value) => `${value.slice(0, value.lastIndexOf(".") + 1)}ABC`);
  assert.equal(await provenIdentity(request(malformed), SECRET, NOW + 1), null);
});

// The pass's format check admits only 64 lower-case hex characters, so none of
// these signatures reaches the comparison; the `aid` cookie's value, which is
// checked whole the same way, is pinned at the gateway in
// `gateway-entry-aid-signature.test.ts`.
const RESHAPED_SIGNATURES: readonly (readonly [shape: string, reshape: (signature: string) => string])[] = [
  ["cut short by one character", (signature) => signature.slice(0, -1)],
  ["emptied", () => ""],
  ["lengthened by one character", (signature) => `${signature}0`],
  ["upper-cased", (signature) => signature.toUpperCase()],
  ["punctuated", (signature) => `${signature.slice(0, 1)}-${signature.slice(1)}`],
];

for (const [shape, reshape] of RESHAPED_SIGNATURES) {
  void test(`a pass whose signature is ${shape} never reaches the comparison`, async () => {
    const cookie = await issueTurnstilePass(ID, SECRET, NOW);
    const malformed = replacePass(cookie, (value) => {
      const signature = value.slice(value.lastIndexOf(".") + 1);
      return `${value.slice(0, value.lastIndexOf(".") + 1)}${reshape(signature)}`;
    });
    assert.equal(await provenIdentity(request(malformed), SECRET, NOW + 1), null);
  });
}

// The identity grammar is the boundary: anything but `anon_` and its 32
// lowercase hex digits is refused both at issue and at parse, so a CRLF
// smuggled into Set-Cookie or a non-anonymous subject is structurally
// impossible rather than caught by a later comparison.
const REJECTED_IDENTITIES: readonly (readonly [shape: string, identity: string])[] = [
  ["a non-anonymous user id", "user:123"],
  ["an underscored user id", "user_123"],
  ["a dot-carrying identity", "anon_0123456789abcdef0123456789abcdef.extra"],
  ["the empty string", ""],
  ["an identity with a newline", "anon_0123456789abcdef0123456789abcde\n"],
  ["an identity missing the prefix", "0123456789abcdef0123456789abcdef"],
  ["upper-case hex digits", "anon_0123456789ABCDEF0123456789ABCDEF"],
];

for (const [shape, identity] of REJECTED_IDENTITIES) {
  void test(`issuing rejects ${shape}`, async () => {
    await assert.rejects(issueTurnstilePass(identity, SECRET, NOW), /anonymous id/u);
  });
}

void test("a pass carrying a non-anonymous identity never parses — even with its valid signature", async () => {
  /* Genuinely differential: the signature is REAL, computed over exactly
   * the payload the forged shape claims — `user_123` passes the signature
   * comparison and only the identity grammar refuses it. The pre-tightening
   * `\w+` pattern would have answered the forged identity here. */
  const expiresAt = NOW + TURNSTILE_WINDOW_MS;
  const signature = await hmacHex(SECRET, `user_123\n${String(expiresAt)}`);
  const forged = new Request("https://animichi.test/v1/chat", {
    headers: { Cookie: `turnstile_pass=${String(expiresAt)}.user_123.${signature}` },
  });
  assert.equal(await provenIdentity(forged, SECRET, NOW + 1), null);
  /* And the same signature machinery over a properly-shaped identity still
   * passes, so the refusal above is the grammar, not a broken signer. */
  const cookie = await issueTurnstilePass(ID, SECRET, NOW);
  assert.equal(await provenIdentity(request(cookie), SECRET, NOW + 1), ID);
});

void test("a garbage leading value never shadows a valid pass", async () => {
  const cookie = await issueTurnstilePass(ID, SECRET, NOW);
  const valid = cookie.split(";")[0] ?? "";
  const mixed = new Request("https://animichi.test/v1/chat", {
    headers: { Cookie: `turnstile_pass=garbage; ${valid}` },
  });
  assert.equal(await provenIdentity(mixed, SECRET, NOW + 1), ID);
});
