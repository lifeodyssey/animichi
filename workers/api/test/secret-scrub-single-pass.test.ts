import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { StorageBackedSession, laneConfig } from "@earendil-works/pi-agent-core/harness/session";
import { KeyLiterals } from "../src/agent/egress/key-literals.ts";
import { SecretScrub } from "../src/agent/egress/secret-scrub.ts";
import { KeyRedactingStorage } from "../src/agent/host/key-redacting-storage.ts";
import { nativeByokModels } from "../src/agent/host/native-models.ts";
import { OperationCredentials } from "../src/agent/host/operation-credentials.ts";
import { guardedStore } from "./doubles/guarded-store.ts";

const REDACTED = "[redacted]";
const COOKIE = "Cookie: session=opaque-session; auth=opaque-auth";
const SET_COOKIE = "Set-Cookie: session=opaque-session; auth=opaque-auth; HttpOnly";
const refuseFetch = () => Promise.reject(new Error("No provider traffic is expected"));

function assertBothRedactors(input: string, expected: string): void {
  assert.equal(new SecretScrub([]).text(input), expected);
  assert.equal(KeyLiterals.NONE.failClosedText(input), expected);
}

async function bindKey(credentials: OperationCredentials, secret: string, operationId: string): Promise<void> {
  const credential = await nativeByokModels({ family: "openai-compatible", provider: "openai", modelId: "gpt-4.1",
    baseUrl: "https://api.openai.com/v1", secret }, refuseFetch);
  credentials.bind(operationId, credential);
}

async function multiKeySession(): Promise<StorageBackedSession> {
  const { store } = await guardedStore([]);
  const credentials = new OperationCredentials();
  await bindKey(credentials, "k", "operation-k");
  await bindKey(credentials, "e", "operation-e");
  const storage = new KeyRedactingStorage(store.received, () => credentials.literals());
  return new StorageBackedSession(store.metadata, storage);
}

void test("multi-key literal replacement is single pass for both redactors", () => {
  assert.equal(new KeyLiterals(["k", "e"]).failClosedText("k"), REDACTED);
  assert.equal(new SecretScrub(["k", "e"]).text("k"), REDACTED);
  assert.equal(new KeyLiterals(["k", "e", "r", "d", "a"]).failClosedText("k"), REDACTED);
  assert.equal(new SecretScrub(["k", "e", "r", "d", "a"]).text("k"), REDACTED);
});

void test("two bound short keys round-trip custom lane config redacted", async () => {
  const session = await multiKeySession();
  const config = { model: { provider: "openai", modelId: "gpt-4.1" }, thinkingLevel: "off" as const,
    activeToolNames: ["read"], custom: "k" };
  await session.setValue(laneConfig("main"), config, BACKGROUND_CONTEXT);
  const stored = await session.getValue(laneConfig("main"), BACKGROUND_CONTEXT);
  assert.ok(stored);
  assert.equal((stored.value as unknown as Record<string, unknown>).custom, REDACTED);
});

void test("Cookie and Set-Cookie headers redact complete values", () => {
  assert.equal(KeyLiterals.NONE.failClosedText(COOKIE), "Cookie: [redacted]");
  assert.equal(new SecretScrub([]).text(COOKIE), "Cookie: [redacted]");
  assert.equal(new SecretScrub([]).text(SET_COOKIE), "Set-Cookie: [redacted]");
});

void test("Cookie header redaction preserves JSON string quotes", () => {
  const source = JSON.stringify({ header: COOKIE });
  const output = new SecretScrub([]).text(source);
  const parsed = JSON.parse(output) as { header: string };
  assert.equal(parsed.header, "Cookie: [redacted]");
  assert.equal(output.includes("opaque-session"), false);
  assert.equal(output.includes("opaque-auth"), false);
});

void test("single-value unquoted cookie still redacts", () => {
  assert.equal(new SecretScrub([]).text("cookie: secret_token"), "cookie: [redacted]");
  assert.equal(KeyLiterals.NONE.failClosedText("cookie: secret_token"), "cookie: [redacted]");
  assert.equal(new SecretScrub([]).text("cookie: mytoken123"), "cookie: [redacted]");
  assert.equal(new SecretScrub([]).text("cookie: opaque-token"), "cookie: [redacted]");
  assert.equal(new SecretScrub([]).text("cookie: onlytoken"), "cookie: [redacted]");
  assert.equal(new SecretScrub([]).text("cookie=secret"), "cookie=[redacted]");
});

void test("JSON quoted Cookie fields redact complete values", () => {
  const cookie = JSON.stringify({ Cookie: "session=opaque-session; auth=opaque-auth" });
  const setCookie = JSON.stringify({ "Set-Cookie": "session=opaque-session; HttpOnly" });
  assert.equal(new SecretScrub([]).text(cookie), '{"Cookie":"[redacted]"}');
  assert.equal(KeyLiterals.NONE.failClosedText(cookie), '{"Cookie":"[redacted]"}');
  assert.equal(new SecretScrub([]).text(setCookie), '{"Set-Cookie":"[redacted]"}');
  assert.equal(KeyLiterals.NONE.failClosedText(setCookie), '{"Set-Cookie":"[redacted]"}');
});

void test("ordinary chat cookie colon is left untouched", () => {
  const sentence = "Try the local cookie: a crisp butter biscuit sold near the station.";
  assert.equal(new SecretScrub([]).text(sentence), sentence);
  assert.equal(KeyLiterals.NONE.failClosedText(sentence), sentence);
});

void test("JSON Cookie with escaped quotes stays valid JSON", () => {
  const source = JSON.stringify({ Cookie: 'session="demo"; theme=light', unit: 1 });
  const scrub = new SecretScrub([]).text(source);
  const literals = KeyLiterals.NONE.failClosedText(source);
  assert.equal(scrub, '{"Cookie":"[redacted]","unit":1}');
  assert.equal(literals, scrub);
  assert.deepEqual(JSON.parse(scrub), { Cookie: "[redacted]", unit: 1 });
});

void test("JSON Set-Cookie with escaped quotes stays valid JSON", () => {
  const source = JSON.stringify({ "Set-Cookie": 'session="demo"; HttpOnly', unit: 1 });
  const scrub = new SecretScrub([]).text(source);
  const literals = KeyLiterals.NONE.failClosedText(source);
  assert.equal(scrub, '{"Set-Cookie":"[redacted]","unit":1}');
  assert.equal(literals, scrub);
  assert.deepEqual(JSON.parse(scrub), { "Set-Cookie": "[redacted]", unit: 1 });
});

void test("prose cookie descriptions stay untouched", () => {
  const first = "Try the local cookie: delicious!";
  const second = "Try the local cookie: a crisp vanilla wafer.";
  assert.equal(new SecretScrub([]).text(first), first);
  assert.equal(KeyLiterals.NONE.failClosedText(first), first);
  assert.equal(new SecretScrub([]).text(second), second);
  assert.equal(KeyLiterals.NONE.failClosedText(second), second);
});

void test("prose cookie Chinese description stays untouched", () => {
  const text = "Try the local cookie: 焦糖味。";
  assert.equal(new SecretScrub([]).text(text), text);
  assert.equal(KeyLiterals.NONE.failClosedText(text), text);
});

void test("empty cookie header never swallows the next line", () => {
  const text = "cookie:\nnext line stays";
  assert.equal(new SecretScrub([]).text(text), text);
  assert.equal(KeyLiterals.NONE.failClosedText(text), text);
});

void test("quoted credential values redact complete content", () => {
  const doubleQuoted = 'PASSWORD="correct horse battery staple"';
  const singleQuoted = "PASSWORD='correct horse battery staple'";
  assertBothRedactors(doubleQuoted, 'PASSWORD="[redacted]"');
  assertBothRedactors(singleQuoted, "PASSWORD='[redacted]'");
});

void test("quoted JSON credential values with punctuation stay valid", () => {
  const source = '{"api_key":"secret,part2;more"}';
  assertBothRedactors(source, '{"api_key":"[redacted]"}');
  assert.deepEqual(JSON.parse(new SecretScrub([]).text(source)), { api_key: "[redacted]" });
  assert.deepEqual(JSON.parse(KeyLiterals.NONE.failClosedText(source)), { api_key: "[redacted]" });
});

void test("escaped quoted JSON credential values stay valid", () => {
  const source = JSON.stringify({ api_key: 'secret "quoted", part2; end', unit: 1 });
  assertBothRedactors(source, '{"api_key":"[redacted]","unit":1}');
  assert.deepEqual(JSON.parse(new SecretScrub([]).text(source)), { api_key: "[redacted]", unit: 1 });
  assert.deepEqual(JSON.parse(KeyLiterals.NONE.failClosedText(source)), { api_key: "[redacted]", unit: 1 });
});

void test("empty quoted credential values stay untouched", () => {
  const password = 'PASSWORD=""';
  const json = '{"api_key":""}';
  assertBothRedactors(password, password);
  assertBothRedactors(json, json);
  assertBothRedactors('PASSWORD="secret value"', 'PASSWORD="[redacted]"');
});

void test("empty JSON cookie fields stay untouched", () => {
  const cookie = '{"Cookie":""}';
  const setCookie = '{"Set-Cookie":""}';
  assertBothRedactors(cookie, cookie);
  assertBothRedactors(setCookie, setCookie);
});

void test("unclosed JSON cookie fields never consume the next line", () => {
  const cookie = '{"Cookie":"\nThe next line says "try again".';
  const setCookie = '{"Set-Cookie":"\nThe next line says "try again".';
  assertBothRedactors(cookie, cookie);
  assertBothRedactors(setCookie, setCookie);
});

void test("null JSON secret fields stay legal JSON", () => {
  const cookie = '{"Cookie":null}';
  const setCookie = '{"Set-Cookie":null}';
  const apiKey = '{"api_key":null}';
  assertBothRedactors(cookie, cookie);
  assertBothRedactors(setCookie, setCookie);
  assertBothRedactors(apiKey, apiKey);
});

void test("non-string JSON credential values stay legal JSON", () => {
  const boolean = '{"api_key":true}';
  const number = '{"api_key":42}';
  const object = '{"api_key":{}}';
  assertBothRedactors(boolean, boolean);
  assertBothRedactors(number, number);
  assertBothRedactors(object, object);
});
