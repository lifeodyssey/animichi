/**
 * The conversation-read boundaries of the Agent HTTP surface.
 *
 * `GET /v1/conversations/{id}/messages` (SESSION-1 #959) is one page of a
 * session read back: its transcript, its revision, the state of its latest run
 * (W1-5 #1254) and the params its runs' tools executed with (E-2 #1381).
 * `GET /v1/conversations` (Card E of the #1317 decomposition) is the index
 * that page belongs to.
 *
 * It is its own module rather than a section of `agent-contract.ts` because it
 * is its own surface: the reads the browser makes of conversations it already
 * owns, each with one use case on each tier
 * (`workers/api/src/agent/views/`). `agent-contract.ts` keeps the shapes that
 * have no such home — health, the BYOK probe, the turn request.
 *
 * `packages/contract/src/index.ts` re-exports these shapes so the root import
 * path is unchanged.
 */

import { z } from "zod";

/**
 * One persisted transcript row (role, content, envelope, timestamp).
 *
 * `response_data` mirrors the scrubbed structured answer the stream publishes
 * (`workers/api/src/agent/views/public-content.ts`): every field is additive
 * and optional, so the exact two-key shape a page served before the widened
 * projection keeps parsing — and is still what the projection emits for a
 * prose row, which has no structured answer at all. The internal envelope
 * fields (`session`, `route_history`, `debug`, `errors`) never enter it.
 */
export const SessionHistoryMessage = z.object({
  role: z.string(),
  operation_id: z.string().optional(),
  /**
   * The custom entry's identity for rows a deterministic commitment
   * recorded — above all `animichi.selection` rows, which never carry an
   * operation id. It is the same id the settled selection's stream uses for
   * its `start.messageId` (`workers/api/src/agent/views/selection-response.ts`),
   * so a reconnecting client can tell the streamed card and the transcript
   * row are ONE commitment instead of two. Model-turn rows never emit it:
   * their identity is the operation id, and an id per transcript row is not
   * an identity the stream shares.
   */
  entry_id: z.string().optional(),
  content: z.string(),
  response_data: z.object({
    intent: z.string().nullish(),
    success: z.boolean().nullish(),
    status: z.string().nullish(),
    message: z.string().nullish(),
    data: z.record(z.string(), z.unknown()).nullable().optional(),
    ui: z.object({ component: z.string() }).nullable().optional(),
    generated_title: z.string().nullable().optional(),
  }).nullable().optional(),
  created_at: z.string(),
});
export type SessionHistoryMessage = z.infer<typeof SessionHistoryMessage>;

/**
 * Why a turn ended `failed` — the `runs_failure_reason_check` vocabulary
 * verbatim (the retired `runs` table's status vocabulary). Bounded on
 * purpose: the reason reaches the browser, so it may name a lifecycle outcome
 * and never an internal detail. `workers/api/test/agent-runs-schema.test.ts`
 * holds this list and the database's CHECK to each other.
 */
export const RunFailureReason = z.enum([
  "lease_expired",
  "deadline_exceeded",
  "provider_failed",
  "tool_failed",
  "cancelled",
  "internal_error",
]);
export type RunFailureReason = z.infer<typeof RunFailureReason>;

/**
 * The state of the session's latest run (W1-5 #1254, spec §二 "断线语义").
 *
 * History reports the native lane's current or latest immutable result. The
 * browser reconnects through the dedicated stream GET; it does not resubmit
 * model input or credentials. `reason` describes a failed native outcome.
 */
export const SessionRunStatus = z.object({
  run_id: z.string(),
  status: z.enum(["running", "succeeded", "failed"]),
  reason: RunFailureReason.nullable().optional(),
});
export type SessionRunStatus = z.infer<typeof SessionRunStatus>;

/**
 * One settled tool step of one of the session's runs (E-2 #1381).
 *
 * This is the SECOND witness `argument_correctness` scores against. What the
 * SD-9 stream publishes live is the model's own account of the call —
 * `tool-input-available.input` is `toolCall.arguments` verbatim — and an
 * evaluator that compared that with itself would be scoring the agent's
 * self-statement. `params` is what the tool actually executed with after
 * validation and coercion (the `after_tool` effective arguments), which is
 * the environment's record of the same call.
 *
 * `params` is JSON TEXT, for two reasons that agree. It is the shape the
 * original evaluator reads its raw witness in — pydantic-evals'
 * `ArgumentCorrectness` does `json.loads(span.arguments)` — and a tool's
 * arguments are arbitrary JSON, so a schema-less object here would emit a
 * `dict[str, object]` into the generated boundary models, which this repo does
 * not allow.
 */
export const SessionHistoryStep = z.object({
  run_id: z.string(),
  step_index: z.number().int().nonnegative(),
  tool_name: z.string(),
  params: z.string(),
});
export type SessionHistoryStep = z.infer<typeof SessionHistoryStep>;

function isJsonText(text: string): boolean {
  try { JSON.parse(text); return true; }
  catch { return false; }
}

/**
 * One tool result the session recorded on the `"main"` branch (#2004).
 *
 * Unlike `SessionHistoryStep`, which exists only where the durable
 * `ExecutionWitness` matched an executed call, this row covers every
 * persisted `toolResult` entry — including validation refusals, unknown
 * tools and aborted calls pi wrote `isError: true` without ever running
 * `after_tool`. `result` is the scrubbed, reference-free projection of the
 * entry's details as JSON text (never the raw internal content text, which
 * carries `result_ref`/`itinerary_ref` handles); it is null for error
 * results and entries without details, because an internal exception string
 * is not a payload the browser may read. `run_id` is nullable on purpose:
 * forked sessions copy entries but no operation records, so their results
 * cannot name the run that produced them.
 */
export const SessionHistoryToolResult = z.object({
  run_id: z.string().nullable(),
  entry_id: z.string(),
  seq: z.number().int().nonnegative(),
  tool_call_id: z.string(),
  tool_name: z.string(),
  is_error: z.boolean(),
  result: z.string().refine(isJsonText, "Expected JSON text").nullable(),
});
export type SessionHistoryToolResult = z.infer<typeof SessionHistoryToolResult>;

/**
 * Per-call (never cumulative, never payer-adjusted) usage pi recorded
 * (`@earendil-works/pi-ai` `Usage`), camelCase flattened to snake_case.
 * `cost` is the raw recorded `cost.total`, not a billing-tier adjustment:
 * rows whose `adjustment` flag is set never enter this projection at all.
 */
export const SessionHistoryUsage = z.object({
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  cache_read: z.number().int().nonnegative(),
  cache_write: z.number().int().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
  cost: z.number().nonnegative(),
});
export type SessionHistoryUsage = z.infer<typeof SessionHistoryUsage>;

/**
 * One model call recorded on the `"main"` branch (#2004): an assistant
 * generation (`kind: "assistant"`, identity from the message itself) or a
 * tool-side completion like `translate_anime_title`'s fallback
 * (`kind: "tool"`, identity from the persisted details). `provider`/`model`
 * are nullable only because rows persisted before the fallback recorded its
 * identity carry neither; every row written since does. `run_id` is
 * nullable for the same fork reason as `SessionHistoryToolResult`.
 */
export const SessionHistoryCall = z.object({
  run_id: z.string().nullable(),
  entry_id: z.string(),
  seq: z.number().int().nonnegative(),
  kind: z.enum(["assistant", "tool"]),
  tool_name: z.string().optional(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  usage: SessionHistoryUsage,
});
export type SessionHistoryCall = z.infer<typeof SessionHistoryCall>;

/**
 * The `GET /v1/conversations/{id}/messages` payload (SESSION-1 #959).
 *
 * `run` is additive (W1-5 #1254): `null` when the session has never opened a
 * turn. It is nullable AND optional because both shapes are real. Null is what
 * either server sends for a session with no run — the Python route that serves
 * this path until #1256 flips the fallback flag emits the key too, since its
 * generated model defaults the field to `None` and the route sets no
 * `response_model_exclude_none`. Absent is every payload captured before this
 * field existed, which today's client still has to keep parsing.
 *
 * `steps` is additive on the same terms (E-2 #1381): every settled step of
 * every run of this session, each under the run that numbered it, so a caller
 * pairing a call with its settled params never has to guess which run answered
 * it. Same two absent shapes — null from the Python route, missing from every
 * payload recorded before it existed.
 */
export const GetSessionHistoryResponse = z.object({
  messages: z.array(SessionHistoryMessage),
  revision: z.number().int().nonnegative(),
  next_offset: z.number().int().nonnegative().nullable(),
  /**
   * The server's own verdict on which clarification is still open: the id
   * (`clarification_id`) of the pending clarification on this session's
   * branch, projected from committed entries — `null` once its candidate was
   * picked or another answer closed it. Clients must judge every clarify
   * card's interactivity against this alone; payloads recorded before the
   * field existed omit it, and a client reading them cannot know, so their
   * clarify rows stay read-only. */
  pending_clarification_id: z.number().int().nullable().optional(),
  run: SessionRunStatus.nullable().optional(),
  steps: z.array(SessionHistoryStep).nullable().optional(),
  /**
   * Every tool result on the `"main"` branch, session-wide and unpaginated
   * (#2004): usage and run outcomes of failed, aborted, deadline-ended or
   * retried turns are never hidden behind the transcript's retry folding,
   * and never split inconsistently across pages.
   */
  tool_results: z.array(SessionHistoryToolResult).nullable().optional(),
  /** Every recorded per-call usage row of the `"main"` branch (#2004). */
  calls: z.array(SessionHistoryCall).nullable().optional(),
  /**
   * The status and failure reason of every run of the `"main"` branch,
   * ordered by start time (#2004); the singular `run` stays the latest one
   * for backward compatibility.
   */
  runs: z.array(SessionRunStatus).nullable().optional(),
});
export type GetSessionHistoryResponse = z.infer<typeof GetSessionHistoryResponse>;

/**
 * One `sessions` row of the `GET /v1/conversations` index (Card E of the
 * #1317 decomposition): the summary the browser sidebar lists, read straight
 * from the table admission owns (`workers/api/src/agent/admission/session-owner.ts`).
 *
 * `title` and `first_query` are nullable, and the null is a real wire value
 * rather than defensiveness. #1608 taught the native tier to write both — the
 * intake stores the caller's first query verbatim, and the first successful
 * settlement fills `title` with its first 20 characters — but between
 * admission and that settlement the conversation exists with `title` unset,
 * and every row created before #1608 has neither column. A key that is absent
 * instead of null is not a shape this route emits.
 *
 * `created_at`/`updated_at` travel as `pg/timestamptz-string@1` reads them:
 * since Prisma rc.21 that is the UTC instant in ISO 8601, with every
 * fractional digit the server sent (`2026-09-10T00:00:00.123456Z`), whatever
 * the session's time zone. They are nullable because the columns are. The
 * sidebar reads neither: what the payload's order carries — newest
 * `updated_at` first — is the semantic.
 */
export const ConversationListRow = z.object({
  session_id: z.string(),
  title: z.string().nullable(),
  first_query: z.string().nullable(),
  created_at: z.string().nullable(),
  updated_at: z.string().nullable(),
});
export type ConversationListRow = z.infer<typeof ConversationListRow>;

/**
 * The `GET /v1/conversations` payload: the caller's own conversations, newest
 * first, capped at the 30 rows the container's `list_sessions` returned
 * before this card moved the route. That cap is the response's own ceiling —
 * the statement hands back at most 30 rows, so a longer body is a defect on
 * this side and is refused rather than forwarded. An array and not an
 * envelope — the browser client parses the top level as a list
 * (`apps/web/src/features/chat/use-conversation-list.ts`), and that is the
 * body it has always been served.
 */
export const ListConversationsResponse = z.array(ConversationListRow).max(30);
export type ListConversationsResponse = z.infer<typeof ListConversationsResponse>;
