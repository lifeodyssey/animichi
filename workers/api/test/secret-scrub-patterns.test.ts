import assert from "node:assert/strict";
import { test } from "node:test";
import { KeyLiterals } from "../src/agent/egress/key-literals.ts";
import {
  REDACTED, SecretScrub, isSecretName, isSensitiveAttribute, propertyEntries, redactCredentialShapes,
} from "../src/agent/egress/secret-scrub.ts";
const BOUND_KEY = "x1x1-x1x1-x1x1-x1x1";
const literals = new KeyLiterals([BOUND_KEY]);
function assertInnocentNamesA(): void {
  assert.equal(isSecretName("keyword"), false, "keyword");
  assert.equal(isSecretName("keyboard"), false, "keyboard");
  assert.equal(isSecretName("keyframe"), false, "keyframe");
  assert.equal(isSecretName("keyed"), false, "keyed");
  assert.equal(isSecretName("monkey"), false, "monkey");
  assert.equal(isSecretName("turkey"), false, "turkey");
}

function assertInnocentNamesB(): void {
  assert.equal(isSecretName("publicKey"), false, "publicKey");
  assert.equal(isSecretName("keyId"), false, "keyId");
  assert.equal(isSecretName("keyIds"), false, "keyIds");
  assert.equal(isSecretName("idempotencyKey"), false, "idempotencyKey");
  assert.equal(isSecretName("apiKeyId"), false, "apiKeyId");
  assert.equal(isSecretName("public_keys"), false, "public_keys");
}

function assertInnocentNamesC(): void {
  assert.equal(isSecretName("tokenizer"), false, "tokenizer");
  assert.equal(isSecretName("primaryKey"), false, "primaryKey");
  assert.equal(isSecretName("keyCount"), false, "keyCount");
  assert.equal(isSecretName("cacheKey"), false, "cacheKey");
  assert.equal(isSecretName("tokenCount"), false, "tokenCount");
}

void test("secret names ignore innocent key words", () => {
  assertInnocentNamesA();
  assertInnocentNamesB();
  assertInnocentNamesC();
});

function assertSensitiveNamesA(): void {
  assert.equal(isSecretName("apiKey"), true, "apiKey");
  assert.equal(isSecretName("api_key"), true, "api_key");
  assert.equal(isSecretName("X-Api-Key"), true, "X-Api-Key");
  assert.equal(isSecretName("apiKeys"), true, "apiKeys");
  assert.equal(isSecretName("APIKey"), true, "APIKey");
  assert.equal(isSecretName("secret_key"), true, "secret_key");
  assert.equal(isSecretName("privateKey"), true, "privateKey");
  assert.equal(isSecretName("access_key"), true, "access_key");
}

function assertSensitiveNamesB(): void {
  assert.equal(isSecretName("signingKey"), true, "signingKey");
  assert.equal(isSecretName("authKey"), true, "authKey");
  assert.equal(isSecretName("encryption_key"), true, "encryption_key");
  assert.equal(isSecretName("sessionKey"), true, "sessionKey");
  assert.equal(isSecretName("authHeader"), true, "authHeader");
  assert.equal(isSecretName("secret"), true, "secret");
  assert.equal(isSecretName("access_token"), true, "access_token");
}

function assertSensitiveNamesC(): void {
  assert.equal(isSecretName("refresh-token"), true, "refresh-token");
  assert.equal(isSecretName("password"), true, "password");
  assert.equal(isSecretName("passwd"), true, "passwd");
  assert.equal(isSecretName("pwd"), true, "pwd");
  assert.equal(isSecretName("credential"), true, "credential");
  assert.equal(isSecretName("authorization"), true, "authorization");
  assert.equal(isSecretName("cookie"), true, "cookie");
}

function assertSensitiveNamesD(): void {
  assert.equal(isSecretName("cookieJar"), true, "cookieJar");
  assert.equal(isSecretName("set-cookie"), true, "set-cookie");
  assert.equal(isSecretName("bearer"), true, "bearer");
  assert.equal(isSecretName("jwt"), true, "jwt");
  assert.equal(isSecretName("ssn"), true, "ssn");
  assert.equal(isSecretName("keys"), true, "keys");
  assert.equal(isSecretName("key"), true, "key");
}

function assertInnocentKeywordsStayUnchanged(): void {
  const kwargs = { primaryKey: "db-1", keyCount: 3, cacheKey: "Kyoto", tokenCount: 12 };
  assert.equal(literals.failClosedValue(kwargs), kwargs);
  const kept = literals.failClosedValue(kwargs) as typeof kwargs;
  assert.deepEqual(kept, kwargs);
  assert.equal(typeof kept.keyCount, "number"); assert.equal(typeof kept.tokenCount, "number");
}

void test("secret names match whole sensitive words and secret compounds", () => {
  assertSensitiveNamesA();
  assertSensitiveNamesB();
  assertSensitiveNamesC();
  assertSensitiveNamesD();
  assertInnocentKeywordsStayUnchanged();
});

function assertSensitiveAttributeShapes(): void {
  assert.equal(isSensitiveAttribute({ name: "authorization", value: "opaque" }), true);
  assert.equal(isSensitiveAttribute({ headerName: "x-api-key", value: "opaque" }), true);
  assert.equal(isSensitiveAttribute({ key: "token", value: "opaque" }), true);
  assert.equal(isSensitiveAttribute({ name: "x-trace", value: "opaque" }), false);
  assert.equal(isSensitiveAttribute({ name: "token" }), false); assert.equal(isSensitiveAttribute({ name: 7, value: "opaque" }), false);
}

function assertPropertyEntriesInspectHiddenAndErrorNames(): void {
  const sample = { visible: 1 };
  Object.defineProperty(sample, "hidden", { value: 2, enumerable: false });
  assert.deepEqual(propertyEntries(sample), [["visible", 1], ["hidden", 2]]);
  assert.deepEqual(propertyEntries(new TypeError("broken"))[0], ["name", "TypeError"]);
}

void test("sensitive attributes and property entries inspect names, headers, non-enumerables and Error names", () => {
  assertSensitiveAttributeShapes();
  assertPropertyEntriesInspectHiddenAndErrorNames();
});

function assertCredentialShapesRedacted(): void {
  assert.equal(redactCredentialShapes(`https://user:${BOUND_KEY}@example.com/?password=one&x=keep`),
    `https://${REDACTED}@example.com/?password=${REDACTED}&x=keep`);
  const basic = "Authorization: Basic dXNlcjpwYXNz";
  assert.equal(redactCredentialShapes(basic), "Authorization: [redacted]");
  assert.equal(new SecretScrub().text(basic), "Authorization: [redacted]");
  assert.equal(new SecretScrub().text("authorization: Bearer opaque-token\nkeep=ok"), "authorization: [redacted]\nkeep=ok");
  assert.equal(redactCredentialShapes("before=1 Authorization: Basic opaque-cred after=2"),
    "before=1 Authorization: [redacted] after=2");
}

function assertStructuredAuthorizationRedacted(): void {
  assert.deepEqual(literals.failClosedValue({ authorization: "Basic opaque-cred", adjacent: "keep", count: 2 }),
    { authorization: REDACTED, adjacent: "keep", count: 2 });
  assert.deepEqual(new SecretScrub().payload({ authorization: "Basic opaque-cred", adjacent: "keep" }),
    { authorization: REDACTED, adjacent: "keep" });
  assert.equal(redactCredentialShapes("authorization: Bearer [redacted]"), "authorization: Bearer [redacted]");
  assert.equal(redactCredentialShapes("Authorization: Basic [redacted]"), "Authorization: Basic [redacted]");
  assert.equal(redactCredentialShapes("token: [redacted]"), "token: [redacted]");
}

void test("credential shapes redact assignments, full authorization schemes, userinfo and already-redacted values", () => {
  assertCredentialShapesRedacted();
  assertStructuredAuthorizationRedacted();
});

void test("text assignments keep business parameter names while redacting secret values", () => {
  const business = "idempotency_key=booking-42&public_key=museum&cache_key=Kyoto&maxTokens=20";
  assert.equal(redactCredentialShapes(business), business);
  assert.equal(new SecretScrub().text(business), business);
  const mixed = "key=alpha&api_key=sk-proj-0Aa0Aa0Aa0Aa0Aa0Aa0Aa0Aa&access_token=beta&client_secret=gamma&idempotency_key=booking-42&public_key=museum&cache_key=Kyoto&primary_key=db-1&key_count=2&token_count=12&maxTokens=20";
  assert.equal(redactCredentialShapes(mixed),
    "key=[redacted]&api_key=[redacted]&access_token=[redacted]&client_secret=[redacted]&idempotency_key=booking-42&public_key=museum&cache_key=Kyoto&primary_key=db-1&key_count=2&token_count=12&maxTokens=20");
});
function assertProsePair(prefix: string, name: string): void {
  const input = `${prefix}${name}=synthetic&cache_key=Kyoto`, expected = `${prefix}${name}=${REDACTED}&cache_key=Kyoto`;
  assert.equal(redactCredentialShapes(input), expected, input);
  assert.equal(new SecretScrub().text(input), expected, input);
}

function assertProsePrefixesRedacted(): void {
  const prose = "note: api_key=synthetic&cache_key=Kyoto";
  const expectedProse = `note: api_key=${REDACTED}&cache_key=Kyoto`;
  assert.equal(redactCredentialShapes(prose), expectedProse);
  assert.equal(new SecretScrub().text(prose), expectedProse);
  assertProsePair("note: ", "key");
  assertProsePair("note: ", "api_key");
  assertProsePair("note: ", "access_token");
}

function assertProsePairVariantsRedacted(): void {
  assertProsePair("params: ", "key");
  assertProsePair("params: ", "api_key");
  assertProsePair("params: ", "access_token");
  assertProsePair("note=", "key");
  assertProsePair("note=", "api_key");
  assertProsePair("note=", "access_token");
}

function assertBusinessAndAuthAssignmentsRedacted(): void {
  assert.equal(redactCredentialShapes("idempotency_key=booking-42"), "idempotency_key=booking-42");
  assert.equal(redactCredentialShapes("public_key=museum"), "public_key=museum");
  assert.equal(redactCredentialShapes("cache_key=Kyoto"), "cache_key=Kyoto");
  assert.equal(redactCredentialShapes("maxTokens=20"), "maxTokens=20");
  assert.equal(redactCredentialShapes("Authorization: Basic opaque-cred"), "Authorization: [redacted]");
  assert.equal(redactCredentialShapes("authorization: Bearer opaque-token"), "authorization: [redacted]");
}

void test("prose prefixes still redact the first secret parameter while keeping trailing business fields", () => {
  assertProsePrefixesRedacted();
  assertProsePairVariantsRedacted();
  assertBusinessAndAuthAssignmentsRedacted();
});
