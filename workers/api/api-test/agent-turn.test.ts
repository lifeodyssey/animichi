/**
 * W1-4's deferred **(api)** evidence, unblocked by W1-7 (#1256).
 *
 * #1253 could not run this: the four catalog tools reach the catalog through a
 * private service binding, so before `/v1/chat` was served by this Worker there
 * was no deployed vehicle that executed them at all (`api-test/README.md`, and
 * the sibling `catalog-api.test.ts` that asserts the other half: the
 * procedures those tools call are unreachable by URL).
 * Once the native edge agent host is deployed, one real turn through the
 * staging edge makes the hop observable from outside: the SSE frames name the
 * tool that ran, and the transcript the turn committed can be read back by id.
 *
 * Opt-in and fail-closed, like every lane in this directory. It needs a real
 * signed-in credential because the ANONYMOUS door is behind Turnstile, which a
 * headless client cannot solve — the anonymous path is covered by the manual
 * journey in `docs/ops/w1-staging-journey.md`, not from here.
 *
 * test-type: api (real network against a deployed origin).
 */
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { laneBearer as bearer, laneFetch } from "./lane-origin.ts";

/** One turn is 4–12s of model time (spec appendix B) plus a cold DO; a turn
 * that has not produced its first tool frame in 90s is a failure, not a wait. */
const TURN_DEADLINE_MS = 90_000;
const READ_DEADLINE_MS = 20_000;

/** A prompt that has one obvious next move: resolve the work by title. */
const RESOLVE_PROMPT = "らき☆すたの聖地巡礼をしたい";
const RESOLVE_TOOL = "resolve_anime";

function chatBody(text: string): string {
  return JSON.stringify({ messages: [{ role: "user", parts: [{ type: "text", text }] }] });
}

/** One turn, submitted the way `apps/web` submits one. */
function postTurn(turnId: string): Promise<Response> {
  return laneFetch("/v1/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${bearer()}`,
      "x-turn-id": turnId,
      "x-locale": "ja",
    },
    body: chatBody(RESOLVE_PROMPT),
    signal: AbortSignal.timeout(TURN_DEADLINE_MS),
  });
}

/** The decoded SD-9 frames of one stream, read to its end. */
async function readFrames(response: Response): Promise<Record<string, unknown>[]> {
  const text = await response.text();
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);
}

interface TurnEvidence {
  readonly status: number;
  readonly sessionId: string | null;
  readonly streamMarker: string | null;
  readonly frames: Record<string, unknown>[];
}

/** One turn's observable outcome, gathered once and shared by the cases below:
 * a turn costs real model time, so it is run once rather than per assertion. */
async function runOneTurn(): Promise<TurnEvidence> {
  const response = await postTurn(`api-lane-${String(Date.now())}`);
  return {
    status: response.status,
    sessionId: response.headers.get("x-session-id"),
    streamMarker: response.headers.get("x-vercel-ai-ui-message-stream"),
    frames: response.headers.get("content-type")?.startsWith("text/event-stream") === true
      ? await readFrames(response)
      : [],
  };
}

let turn: TurnEvidence;

before(async () => { turn = await runOneTurn(); }, { timeout: TURN_DEADLINE_MS + READ_DEADLINE_MS });

void test("the deployed edge answers a chat turn from its own agent tier", () => {
  assert.equal(turn.status, 200);
  assert.equal(turn.streamMarker, "v1", "an SD-9 stream, not the 202 accepted-run fallback");
  assert.ok(turn.sessionId, "the response must name the conversation the turn committed on");
});

void test("the turn really called resolve_anime — the tool hop is observable at last", () => {
  const started = turn.frames.filter((frame) => frame.type === "tool-input-start");
  assert.ok(
    started.some((frame) => frame.toolName === RESOLVE_TOOL),
    `no ${RESOLVE_TOOL} call in ${String(started.length)} tool frames`,
  );
});

void test("the tool answered through the private CATALOG binding, not with an error", () => {
  const call = turn.frames.find((frame) => frame.type === "tool-input-start" && frame.toolName === RESOLVE_TOOL);
  assert.ok(call);
  const outputs = turn.frames.filter((frame) => frame.toolCallId === call.toolCallId);
  assert.ok(
    outputs.some((frame) => frame.type === "tool-output-available"),
    "the call produced only tool-output-error frames",
  );
});

void test("the turn is readable back by conversation id, with its run's terminal status", async () => {
  const sessionId = turn.sessionId;
  assert.ok(sessionId);
  const response = await laneFetch(`/v1/conversations/${encodeURIComponent(sessionId)}/messages`, {
    headers: { Authorization: `Bearer ${bearer()}` },
    signal: AbortSignal.timeout(READ_DEADLINE_MS),
  });
  assert.equal(response.status, 200);
  const history = await response.json<{ messages: { role: string }[]; run: { status: string } | null }>();
  assert.deepEqual(history.messages.map((message) => message.role).slice(0, 1), ["user"]);
  assert.equal(history.run?.status, "succeeded");
});

interface AnswerRow { response_data: { intent?: string; message?: string } | null }
interface HistoryRead {
  messages: AnswerRow[];
  tool_results?: { run_id: string | null; tool_name: string; is_error: boolean; result: string | null }[] | null;
  calls?: { run_id: string | null; kind: string; provider: string | null; model: string | null;
    usage: { input: number; output: number; total_tokens: number; cost: number } }[] | null;
  runs?: { run_id: string; status: string; reason?: string }[] | null;
}

/** The turn's history page, read back the way the browser reads it. */
async function readHistory(): Promise<HistoryRead> {
  const sessionId = turn.sessionId;
  assert.ok(sessionId);
  const response = await laneFetch(`/v1/conversations/${encodeURIComponent(sessionId)}/messages`, {
    headers: { Authorization: `Bearer ${bearer()}` },
    signal: AbortSignal.timeout(READ_DEADLINE_MS),
  });
  assert.equal(response.status, 200);
  return response.json<HistoryRead>();
}

void test("the history read projects every tool result and the scrubbed structured answer (#2004)", async () => {
  const history = await readHistory();
  assert.ok(Array.isArray(history.tool_results) && history.tool_results.length > 0, "every tool result of the turn is projected");
  assert.ok(history.tool_results.some((row) => row.tool_name === RESOLVE_TOOL), "the resolve call appears in tool_results");
  const scrubbed = history.tool_results.filter((row) => !row.is_error);
  assert.ok(scrubbed.every((row) => row.result !== null && !row.result.includes("result_ref")), "scrubbed JSON text, never raw internal handles");
  const answer = history.messages.find((message) => message.response_data !== null)?.response_data;
  assert.equal(typeof answer?.message, "string", "response_data carries the scrubbed structured answer");
  assert.equal(typeof answer?.intent, "string");
});

void test("the history read projects per-call usage and the run's outcome (#2004)", async () => {
  const history = await readHistory();
  assert.ok(Array.isArray(history.calls) && history.calls.length > 0, "per-call usage rows are projected");
  const assistants = history.calls.filter((call) => call.kind === "assistant");
  assert.ok(assistants.length > 0 && assistants.every((call) => typeof call.provider === "string" && typeof call.model === "string"));
  assert.ok(assistants.every((call) => call.usage.total_tokens > 0), "each generation reports its own non-zero usage");
  assert.ok(Array.isArray(history.runs) && history.runs.some((run) => run.status === "succeeded"));
});
