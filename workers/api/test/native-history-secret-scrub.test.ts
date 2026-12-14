import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { branchTip, insertEntry, setValue } from "@earendil-works/pi-agent-core/harness/session";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { DoubledStorage } from "./doubles/history-storage.ts";

const MESSAGE_ID = "secret-scrub-message";

async function readUserIdMessage(text: string): Promise<string | undefined> {
  const storage = new DoubledStorage({ now: () => 0 });
  await storage.commit([
    insertEntry({ id: MESSAGE_ID, parentId: null, type: "message", message: { role: "user", content: text, timestamp: 0 } }),
    setValue(branchTip("main"), MESSAGE_ID),
  ], context);
  const read = await readHistoryStorage(storage, { offset: 0, limit: 5 }, context);
  const message = read.messages[0];
  assert.ok(message);
  assert.equal(message.role, "user");
  return message.content;
}

void test("history readback redacts a secret parameter after prose while keeping trailing business fields", async () => {
  const prose = "note: api_key=synthetic&cache_key=Kyoto";
  assert.equal(await readUserIdMessage(prose), "note: api_key=[redacted]&cache_key=Kyoto");
  for (const prefix of ["note: ", "params: ", "note="]) {
    for (const name of ["key", "api_key", "access_token"]) {
      const input = `${prefix}${name}=synthetic&cache_key=Kyoto&idempotency_key=booking-42&public_key=museum&maxTokens=20`;
      const expected = `${prefix}${name}=[redacted]&cache_key=Kyoto&idempotency_key=booking-42&public_key=museum&maxTokens=20`;
      assert.equal(await readUserIdMessage(input), expected, input);
    }
  }
});
