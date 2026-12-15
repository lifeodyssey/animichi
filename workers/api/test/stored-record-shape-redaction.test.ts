import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { branchTip, insertEntry, setValue } from "@earendil-works/pi-agent-core/harness/session";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { guardedStore, type GuardedStore } from "./doubles/guarded-store.ts";

const REDACTED = "[redacted]";
const SHAPE = "sk-abcdefgh";

function userEntry(id: string, text: string) {
  return insertEntry({ id, parentId: null, type: "message", message: { role: "user", content: text, timestamp: 0 } });
}

async function receivedMessageText(store: GuardedStore, id: string): Promise<string> {
  const entries = await store.received.getEntries([id], BACKGROUND_CONTEXT);
  const entry = entries.get(id);
  assert.ok(entry?.type === "message" && entry.message.role === "user");
  const content = entry.message.content;
  assert.ok(typeof content === "string");
  return content;
}

async function storedUserText(secrets: readonly string[], id: string, text: string) {
  const { store, committed } = await guardedStore(secrets);
  await committed.commit([userEntry(id, text), setValue(branchTip("main"), id)], BACKGROUND_CONTEXT);
  const raw = await receivedMessageText(store, id);
  const read = await readHistoryStorage(committed, { offset: 0, limit: 5 }, BACKGROUND_CONTEXT);
  return { raw, shown: read.messages[0]?.content };
}

void test("bound short keys shape-redact stored message content before readback", async () => {
  assert.deepEqual(await storedUserText(["e"], "shape-e", SHAPE), { raw: REDACTED, shown: REDACTED });
  assert.deepEqual(await storedUserText(["k"], "shape-k", SHAPE), { raw: REDACTED, shown: REDACTED });
  assert.deepEqual(await storedUserText(["e", "k"], "shape-ek", SHAPE), { raw: REDACTED, shown: REDACTED });
});

void test("overlapping bound literals redact stored message content before readback", async () => {
  assert.deepEqual(await storedUserText(["ABC", "BCD"], "cross-ab", "+ABCD!"), { raw: "+[redacted]!", shown: "+[redacted]!" });
  assert.deepEqual(await storedUserText(["BCD", "ABC"], "cross-ba", "+ABCD!"), { raw: "+[redacted]!", shown: "+[redacted]!" });
});
