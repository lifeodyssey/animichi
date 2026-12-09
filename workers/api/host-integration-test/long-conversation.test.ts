import test from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { NeonSessionRepo } from "@animichi/pi-session-neon";
import { nativeClient } from "../src/native-client.ts";
import { storedConversation, tokensOf, type SentRequest } from "../test/long-conversation.ts";
import { chatBody, chatHeaders, defaultWorker, respondCompletion } from "./default-worker.ts";
import { dsn, IDENTITY, pool, SESSION } from "./postgres.ts";

/** A conversation the visitor had before the platform limited what it sends. */
async function storeConversation() {
  const db = await nativeClient(dsn);
  const session = await new NeonSessionRepo(db).create({ id: SESSION }, context);
  const branch = await session.createBranch("main", null, context);
  for (const message of storedConversation(400_000, 20_000)) await branch.appendMessage(message, context);
  await session.close(context);
  await db.close();
  await pool.query("INSERT INTO sessions (id,user_id) VALUES ($1,$2)", [SESSION, IDENTITY]);
}

void test("the deployed host answers the next question of a conversation far past the platform's limit", async (t) => {
  await storeConversation();
  const sent: SentRequest[] = [];
  const { worker } = await defaultWorker(t, {}, { model: async (request) => { sent.push(await request.json()); return respondCompletion(); } });
  const response = await worker.dispatchFetch("https://host.test/v1/chat", { method: "POST", headers: chatHeaders, body: chatBody });
  const wire = await response.text();
  assert.equal(response.status, 200, wire);
  assert.match(wire, /"intent":"greet_user"/);
  assert.equal(sent.length, 1);
  assert.ok(tokensOf(sent[0]) < 200_000, `${String(tokensOf(sent[0]))} tokens`);
  const history = await worker.dispatchFetch(`https://host.test/v1/conversations/${SESSION}/messages`);
  const { messages } = await history.json() as { messages: { content: string }[] };
  assert.ok(messages.some((message) => message.content === "Question 0"));
  assert.ok(messages.some((message) => message.content === "Hello from the native host"));
});
