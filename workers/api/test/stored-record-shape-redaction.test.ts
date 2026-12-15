import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { branchTip, insertEntry, setValue } from "@earendil-works/pi-agent-core/harness/session";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { guardedStore } from "./doubles/guarded-store.ts";

const REDACTED = "[redacted]";
const SHAPE = "sk-abcdefgh";

function userEntry(id: string, text: string) {
  return insertEntry({ id, parentId: null, type: "message", message: { role: "user", content: text, timestamp: 0 } });
}

async function readStoredUserText(secrets: readonly string[], id: string, text: string): Promise<string | undefined> {
  const { committed } = await guardedStore(secrets);
  await committed.commit([userEntry(id, text), setValue(branchTip("main"), id)], BACKGROUND_CONTEXT);
  const read = await readHistoryStorage(committed, { offset: 0, limit: 5 }, BACKGROUND_CONTEXT);
  return read.messages[0]?.content;
}

void test("bound short keys shape-redact stored message content before readback", async () => {
  assert.equal(await readStoredUserText(["e"], "shape-e", SHAPE), REDACTED);
  assert.equal(await readStoredUserText(["k"], "shape-k", SHAPE), REDACTED);
  assert.equal(await readStoredUserText(["e", "k"], "shape-ek", SHAPE), REDACTED);
});

void test("overlapping bound literals redact stored message content before readback", async () => {
  assert.equal(await readStoredUserText(["ABC", "BCD"], "cross-ab", "+ABCD!"), "+[redacted]!");
  assert.equal(await readStoredUserText(["BCD", "ABC"], "cross-ba", "+ABCD!"), "+[redacted]!");
});
