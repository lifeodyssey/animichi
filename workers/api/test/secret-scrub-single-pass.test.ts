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
