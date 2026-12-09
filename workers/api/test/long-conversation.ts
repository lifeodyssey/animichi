import type { TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { MemorySessionRepo, type Session } from "@earendil-works/pi-agent-core/harness/session";
import { createPilgrimageHarness } from "@animichi/agent/harness";
import { createCatalogClient } from "@animichi/agent/tools";
import { nativeByokModels, nativeHostModels } from "../src/agent/host/native-models.ts";
import { installPlatformCompaction } from "../src/agent/host/platform-compaction.ts";

/** Pi's own estimate, which decides when it compacts. */
const CHARS_PER_TOKEN = 4;
const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

type StoredMessage = Parameters<Awaited<ReturnType<Session["createBranch"]>>["appendMessage"]>[0];

/** An answer as an earlier turn stored it, with the context size its provider reported. */
export function storedAnswer(text: string, contextTokens: number): StoredMessage {
  return { role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "xiaomi", model: "mimo-v2.6-flash", stopReason: "stop",
    usage: { input: contextTokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: contextTokens, cost: NO_COST }, timestamp: Date.now() };
}

/** A conversation as it was stored, one question and one answer a turn, until it holds `tokens`. */
export function storedConversation(tokens: number, turnTokens = 4_000): StoredMessage[] {
  const filler = "a".repeat(turnTokens * CHARS_PER_TOKEN);
  return Array.from({ length: Math.ceil(tokens / turnTokens) }, (_, turn): StoredMessage[] => [
    { role: "user", content: `Question ${String(turn)}`, timestamp: Date.now() },
    storedAnswer(`Answer ${String(turn)} ${filler}`, (turn + 1) * turnTokens),
  ]).flat();
}

interface SentMessage { role: string; content: string | { text?: string }[] | null }
/** What one model request put on the wire. */
export interface SentRequest { readonly messages: SentMessage[]; readonly max_tokens?: number; readonly max_completion_tokens?: number }
export const tokensOf = (request: SentRequest | undefined) => Math.ceil(JSON.stringify(request?.messages).length / CHARS_PER_TOKEN);
export const says = (request: SentRequest | undefined, text: string) => JSON.stringify(request?.messages).includes(text);

/** One streamed completion: the tool call when it names a tool, the prose otherwise. */
export interface Reply { text?: string; tool?: string; args?: object; promptTokens?: number }
function completion({ text, tool, args, promptTokens = 100 }: Reply) {
  const delta = tool ? { tool_calls: [{ index: 0, id: `call-${tool}`, type: "function", function: { name: tool, arguments: JSON.stringify(args) } }] } : { content: text };
  const chunk = { id: "reply", object: "chat.completion.chunk", created: 0, model: "mimo-v2.6-flash", choices: [{ index: 0, delta, finish_reason: tool ? "tool_calls" : "stop" }],
    usage: { prompt_tokens: promptTokens, completion_tokens: 10, total_tokens: promptTokens + 10 } };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
}

/** The provider, answering in order, and everything it was sent. */
export function scriptedProvider(replies: Reply[]) {
  const sent: SentRequest[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    sent.push(await new Request(input, init).json());
    return completion(replies[sent.length - 1] ?? { text: "No reply was scripted." });
  };
  return { sent, fetch };
}

export const platformModels = (fetch: typeof globalThis.fetch) => nativeHostModels("server-key", fetch);
export const memberModels = (fetch: typeof globalThis.fetch) => nativeByokModels({ family: "openai-compatible", provider: "openai", baseUrl: "https://api.openai.com/v1", modelId: "gpt-4.1", secret: "member-key" }, fetch);

/** The stored conversation, reopened on the host's models and its compaction. */
export async function reopened(t: TestContext, stored: StoredMessage[], { models, model }: Pick<Awaited<ReturnType<typeof platformModels | typeof memberModels>>, "models" | "model">, catalog: object = {}) {
  const repo = new MemorySessionRepo();
  const session = await repo.create({}, context);
  const branch = await session.createBranch("main", null, context);
  for (const message of stored) await branch.appendMessage(message, context);
  const { harness } = await createPilgrimageHarness({ session, models, model, toolContext: { session, branch: "main", locale: "en",
    catalog: createCatalogClient(() => Promise.resolve(Response.json(catalog))), assertAuthorized: () => Promise.resolve(), reserveToolUsage: () => Promise.resolve() } }, context);
  const lane = await harness.lane("main", context);
  installPlatformCompaction(harness, lane);
  t.after(() => harness.close(context));
  return { session, lane };
}
