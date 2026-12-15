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

void test("history readback redacts prose secret parameters after note=", async () => {
  await assertProseRedacted("note=", "key");
  await assertProseRedacted("note=", "api_key");
  await assertProseRedacted("note=", "access_token");
});
