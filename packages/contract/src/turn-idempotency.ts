/**
 * The machine-readable `x-turn-id` idempotency semantics of `POST /v1/chat`
 * (issue #2001), published exactly as `workers/api` implements them.
 *
 * This module is the one declaration three consumers read:
 *  - `scripts/emit-openapi.ts` composes the published OpenAPI document's
 *    `POST /v1/chat` metadata out of these tables, so the document cannot
 *    drift from the machine-readable copy;
 *  - the `workers/api` admission/selection parity tests assert every rule
 *    here against the live implementation, so the implementation cannot
 *    drift from it either;
 *  - clients read the emitted `agent-openapi.json`.
 *
 * Like `src/agent-paths.ts` and `src/constants.ts`, this module is read at
 * runtime by `workers/api` tests running under plain `node --test` (type
 * stripping, no tsx): it MUST stay free of runtime imports, free of relative
 * `.js` imports, and strictly erasable TypeScript (no enums, no namespaces).
 */

/** The optional idempotency-key header of `POST /v1/chat`. */
export const TURN_ID_HEADER = "x-turn-id";

/** The longest key, after trimming, the tier accepts (`HEADER_KEY_MAX_CHARS`). */
export const TURN_ID_MAX_CHARS = 200;

/** Header normalization rules, each verified against the live implementation. */
export const TURN_ID_NORMALIZATION = {
  /** Leading/trailing whitespace is trimmed: `" abc "` and `"abc"` are the same key. */
  trimmed: true,
  /** Absent or whitespace-only counts as absent: the server mints a fresh UUID, so nothing can replay. */
  blankCountsAsAbsent: true,
  /** A trimmed key longer than the maximum is REFUSED, never truncated and never minted. */
  overlongRefusedStatus: 422,
  /** The refusal is the chat-envelope's `invalid JSON body` 422, not an idempotency error. */
  overlongRefusedBody: { detail: "invalid JSON body" },
} as const;

/** The key space turns are deduplicated in. */
export const TURN_ID_SCOPE = {
  /** The key is scoped per session: `(sessionId, clientMessageId)`. */
  scopedPerSession: true,
  /** Model turns and selection turns share one key space: a selection key reused as a model key conflicts. */
  sharedAcrossKinds: true,
} as const;

/**
 * Model-turn digest fields in the exact serialized order
 * (`request-intent.ts`): the JSON array `[payer, text, modelIdentity, locale,
 * origin]` is hashed with SHA-256. `modelIdentity` is
 * `{ provider, modelId, baseUrl }` (so a BYOK model switch on retry is a
 * conflict), `locale` defaults to `"ja"`, and `origin` is `{ lat, lng }` or
 * `undefined`. `identityId` and `sessionId` are NOT digest fields: the key is
 * already scoped per session, and a different identity in the same session is
 * an ownership refusal, not a replay.
 */
export const MODEL_DIGEST_FIELDS = ["payer", "text", "modelIdentity", "locale", "origin"] as const;

/**
 * Selection-turn digest fields in the exact serialized order
 * (`selection-intent.ts`): the JSON array `[payer, selection]` is hashed with
 * SHA-256, where `selection` is the validated `SelectionRequest`.
 */
export const SELECTION_DIGEST_FIELDS = ["payer", "selection"] as const;

/**
 * The persisted admission rejection reasons the replayed `void` response
 * distinguishes (`admit-model-request.ts` / `native-admission-response.ts`).
 * `wireCode` is the emitted `error.code`, NOT the persisted reason: the two
 * differ (e.g. `anonymous_quota_exhausted` → `anon_quota_exhausted`).
 * `carriesQuotaResetsAt` marks the branches that carry `data.quota_resets_at`
 * — recomputed from the CURRENT UTC date at replay time (it updates across
 * UTC midnight rather than being a frozen byte copy); `anonymous_budget_exhausted`
 * and the fallback intentionally omit `data`.
 */
export const VOID_REPLAY_REASONS = {
  anonymous_quota_exhausted: { wireCode: "anon_quota_exhausted", carriesQuotaResetsAt: true },
  anonymous_budget_exhausted: { wireCode: "anon_budget_exhausted", carriesQuotaResetsAt: false },
  user_quota_exhausted: { wireCode: "user_quota_exhausted", carriesQuotaResetsAt: true },
  user_budget_exhausted: { wireCode: "user_budget_exhausted", carriesQuotaResetsAt: true },
} as const;

/** The persisted reason every OTHER void replay falls back from, including `"unaccepted"` when `rejectionReason` is null. */
export const VOID_REPLAY_FALLBACK = { wireCode: "operation_refused", carriesQuotaResetsAt: false } as const;

/**
 * The replay outcomes of a model turn resubmitted with the same key, the same
 * kind, and the same digest. The status is the same across every replay of
 * the same turn, and a `void` replay carries the same wire `error.code`.
 */
export const MODEL_REPLAY_OUTCOMES = {
  /** The original admission is still queued: 202 with the SAME `run_id` / `operation_id`. */
  pending: { status: 202, body: "{ session_id, run_id, operation_id, streaming: false }" },
  /** Accepted or settled: 200 `text/event-stream` replaying the original turn stream. */
  replayed: { status: 200, contentType: "text/event-stream", headers: ["x-session-id", "x-operation-id", "x-vercel-ai-ui-message-stream"] },
  /** Refused: 403 replaying the same wire error code (`VOID_REPLAY_REASONS` / `VOID_REPLAY_FALLBACK`). */
  void: { status: 403 },
} as const;

/**
 * The replay outcomes of a selection turn resubmitted with the same key.
 * Selection turns have no `run_id` (`operationId` is null).
 */
export const SELECTION_REPLAY_OUTCOMES = {
  /** Settled: 200 `text/event-stream` replaying the one-shot UIMessage result stream. */
  settled: { status: 200, contentType: "text/event-stream" },
  /** Refused: 409 `{ error: { code: "selection_refused" } }`. */
  void: { status: 409, wireCode: "selection_refused" },
  /** Still unfinished: 409 `{ error: { code: "turn_in_flight", message } }`. */
  pending: { status: 409, wireCode: "turn_in_flight" },
} as const;

/**
 * A session owned by another identity — or a nonexistent session for a
 * selection turn — is refused with this shape, never with an idempotency key.
 */
export const OWNERSHIP_REFUSAL = { status: 404, body: { detail: "Conversation not found." } } as const;

/**
 * The three DISTINCT causes of a 409 `turn_in_flight` answer, documented
 * separately because the caller's remedy differs per cause.
 */
export const TURN_IN_FLIGHT_CAUSES = {
  /** The key was already used with a different kind or a different digest — the caller MUST use a new key. */
  conflict: "the key was already used with a different kind or digest; use a new key",
  /** Another turn in the same session is still unfinished — wait for it to finish before submitting. */
  blocked: "another turn in this session is still unfinished; wait for it to finish",
  /** The same selection turn is still unfinished — retry later with the same key. */
  selectionPending: "this selection turn is still unfinished; retry later",
} as const;

/** The concise OpenAPI response descriptions of `POST /v1/chat`, keyed by status. */
export const TURN_ID_RESPONSES = {
  "200": "The turn is streaming, or an already accepted/settled turn is being replayed: the original UIMessage stream.",
  "202": "The turn was admitted (or a same-key replay of a still-queued admission): `{ session_id, run_id, operation_id, streaming: false }` — poll or reconnect for the stream.",
  "403": "The turn was refused, or a same-key replay of a refused turn: the same wire error.code as the original refusal (anon_quota_exhausted, anon_budget_exhausted, user_quota_exhausted, user_budget_exhausted, or operation_refused).",
  "404": "The session is not owned by this identity (or does not exist for a selection turn).",
  "409": "A turn conflicts: the key was reused with different content, another turn is still running in this session, or the same selection turn is still unfinished.",
  "422": "The request could not be read as a turn, including an `x-turn-id` key longer than 200 characters after trimming.",
} as const;

/**
 * The OpenAPI operation description of `POST /v1/chat`'s idempotency
 * semantics, composed here once so the emitted document and the parity
 * assertions quote the same sentences.
 */
export const TURN_ID_OPENAPI_DESCRIPTION = [
  "Submit one chat turn (a model turn, or a deterministic selection turn when the body carries selection fields).",
  `The optional \`${TURN_ID_HEADER}\` header is the caller's idempotency key: resubmitting a request with the same key inside the same session replays the original turn instead of opening a second one.`,
  "Leading and trailing whitespace is trimmed; an absent or whitespace-only header counts as absent, and the server mints a fresh key for it so nothing can replay.",
  `A key longer than ${String(TURN_ID_MAX_CHARS)} characters after trimming is refused with 422 and never truncated.`,
  "The key is scoped per session, and model turns and selection turns share one key space.",
  `Reusing the key with a different kind or different content (the digest covers ${[...MODEL_DIGEST_FIELDS].join(", ")} for model turns and ${[...SELECTION_DIGEST_FIELDS].join(", ")} for selection turns) is a 409 conflict — use a new key; a 409 may also mean another turn in the session is still unfinished.`,
  "Replaying a still-queued model turn answers 202 with the same run id; replaying an accepted or settled turn answers 200 with the original stream; replaying a refused turn answers 403 with the same error code.",
  `A refused replay carrying ${Object.keys(VOID_REPLAY_REASONS).filter((reason) => VOID_REPLAY_REASONS[reason as keyof typeof VOID_REPLAY_REASONS].carriesQuotaResetsAt).join(", ")} carries a quota_resets_at recomputed at replay time.`,
].join(" ");
