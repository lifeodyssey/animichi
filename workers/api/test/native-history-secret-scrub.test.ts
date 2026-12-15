import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { branchTip, insertEntry, setValue } from "@earendil-works/pi-agent-core/harness/session";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { DoubledStorage } from "./doubles/history-storage.ts";

const MESSAGE_ID = "secret-scrub-message";

async function userMessageStorage(text: string): Promise<DoubledStorage> {
  const storage = new DoubledStorage({ now: () => 0 });
  await storage.commit([
    insertEntry({ id: MESSAGE_ID, parentId: null, type: "message", message: { role: "user", content: text, timestamp: 0 } }),
    setValue(branchTip("main"), MESSAGE_ID),
  ], context);
  return storage;
}

async function readUserIdMessage(text: string): Promise<string | undefined> {
  const read = await readHistoryStorage(await userMessageStorage(text), { offset: 0, limit: 5 }, context);
  const message = read.messages[0];
  assert.ok(message);
  assert.equal(message.role, "user");
  return message.content;
}

async function assertProseRedacted(prefix: string, name: string): Promise<void> {
  const input = `${prefix}${name}=synthetic&cache_key=Kyoto&idempotency_key=booking-42&public_key=museum&maxTokens=20`;
  const expected = `${prefix}${name}=[redacted]&cache_key=Kyoto&idempotency_key=booking-42&public_key=museum&maxTokens=20`;
  assert.equal(await readUserIdMessage(input), expected, input);
}

void test("history readback redacts a secret parameter after prose while keeping trailing business fields", async () => {
  const prose = "note: api_key=synthetic&cache_key=Kyoto";
  assert.equal(await readUserIdMessage(prose), "note: api_key=[redacted]&cache_key=Kyoto");
});

void test("history readback redacts prose secret parameters for note and params", async () => {
  await assertProseRedacted("note: ", "key");
  await assertProseRedacted("note: ", "api_key");
  await assertProseRedacted("note: ", "access_token");
  await assertProseRedacted("params: ", "key");
  await assertProseRedacted("params: ", "api_key");
  await assertProseRedacted("params: ", "access_token");
});

void test("history readback keeps escaped JSON cookie fields valid", async () => {
  const cookie = JSON.stringify({ Cookie: 'session="demo"; theme=light', unit: 1 });
  const setCookie = JSON.stringify({ "Set-Cookie": 'session="demo"; HttpOnly', unit: 1 });
  const cookieOut = await readUserIdMessage(cookie);
  const setCookieOut = await readUserIdMessage(setCookie);
  assert.equal(cookieOut, '{"Cookie":"[redacted]","unit":1}');
  assert.equal(setCookieOut, '{"Set-Cookie":"[redacted]","unit":1}');
  assert.deepEqual(JSON.parse(cookieOut as string), { Cookie: "[redacted]", unit: 1 });
  assert.deepEqual(JSON.parse(setCookieOut as string), { "Set-Cookie": "[redacted]", unit: 1 });
});

void test("history readback preserves prose cookie descriptions", async () => {
  const first = "Try the local cookie: delicious!";
  const other = "Try the local cookie: a crisp vanilla wafer.";
  const chinese = "Try the local cookie: 焦糖味。";
  assert.equal(await readUserIdMessage(first), first);
  assert.equal(await readUserIdMessage(other), other);
  assert.equal(await readUserIdMessage(chinese), chinese);
});

void test("history readback redacts prose secret parameters after note=", async () => {
  await assertProseRedacted("note=", "key");
  await assertProseRedacted("note=", "api_key");
  await assertProseRedacted("note=", "access_token");
});
