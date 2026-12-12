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

/** The optional session header that scopes turn idempotency. */
export const CHAT_SESSION_ID_HEADER = "x-session-id";

export const CHAT_SESSION_ID_DESCRIPTION = "Session UUID. For a new model conversation that must be retryable even if the first response is lost, generate a canonical UUID before the initial POST and reuse it on retries. For an existing conversation, send its UUID. When this header is absent or blank, the server generates a fresh session ID for the request.";

/** The optional idempotency-key header of `POST /v1/chat`. */
export const TURN_ID_HEADER = "x-turn-id";

export const TURN_ID_HEADER_DESCRIPTION = "Optional idempotency key. Trim leading and trailing whitespace before validating and sending. Replay requires the same session, turn kind and request digest.";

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
 * kind, and the same digest. The HTTP status depends on the current admission
 * state. A `void` replay carries the same wire `error.code`.
 */
export const MODEL_REPLAY_OUTCOMES = {
  /** The original admission is still queued: 202 with the SAME `run_id` / `operation_id`. */
  pending: { status: 202, body: "{ session_id, run_id, operation_id, streaming: false }" },
  /** Accepted or settled: 200 `text/event-stream` replaying the original turn stream. */
  replayed: { status: 200, contentType: "text/event-stream", headers: [CHAT_SESSION_ID_HEADER, "x-operation-id", "x-vercel-ai-ui-message-stream"] },
  /** Refused: 403 replaying the same wire error code (`VOID_REPLAY_REASONS` / `VOID_REPLAY_FALLBACK`). */
  void: { status: 403 },
} as const;

/**
 * The replay outcomes of a selection turn resubmitted with the same key.
 * A persisted pending selection resumes on an idle execution lane. A selection
 * that cannot resume while the lane is active returns the `pending` outcome.
 * Selection turns have no `run_id` (`operationId` is null).
 */
export const SELECTION_REPLAY_OUTCOMES = {
  /** Settled: 200 `text/event-stream` replaying the one-shot UIMessage result stream. */
  settled: { status: 200, contentType: "text/event-stream" },
  /** Refused: 409 `{ error: { code: "selection_refused" } }`. */
  void: { status: 409, wireCode: "selection_refused" },
  /** Unfinished while the execution lane is active: 409 `{ error: { code: "turn_in_flight", message } }`. */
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
  /** The same selection turn is unfinished while the execution lane is active. */
  selectionPending: "this selection turn is still unfinished while the execution lane is active; retry later with the same key",
} as const;

/** The concise OpenAPI response descriptions of `POST /v1/chat`, keyed by status. */
export const TURN_ID_RESPONSES = {
  "200": "Successful response",
  "202": "A model turn is queued. A queued replay returns the same session_id, run_id and operation_id, with streaming set to false.",
  "403": "The request was forbidden. A model turn refusal replay returns the original wire error code.",
  "404": "Conversation not found. This includes a selection turn for a nonexistent session.",
  "409": "The turn is in flight (turn_in_flight), or a selection turn was refused (selection_refused).",
  "422": "The body is invalid, including when the trimmed x-turn-id exceeds the character limit.",
} as const;

/**
 * The OpenAPI operation description of `POST /v1/chat`'s idempotency
 * semantics, composed here once so the emitted document and the parity
 * assertions quote the same sentences.
 */
export const TURN_ID_OPENAPI_DESCRIPTION = [
  "Submit one chat turn (a model turn, or a deterministic selection turn when the body carries selection fields).",
  `The optional \`${TURN_ID_HEADER}\` header is the caller's idempotency key: resubmitting a request with the same key inside the same session replays the original turn instead of opening a second one. Reuse the same \`${CHAT_SESSION_ID_HEADER}\` on retries. Without it, the server generates a fresh session ID for each request.`,
  `The server trims leading and trailing whitespace. An absent or blank header receives a fresh UUID, so each such request gets a new key. A trimmed key longer than ${String(TURN_ID_MAX_CHARS)} characters receives ${String(TURN_ID_NORMALIZATION.overlongRefusedStatus)} with \`detail: "${TURN_ID_NORMALIZATION.overlongRefusedBody.detail}"\`.`,
  "Model and selection turns share one key space per session. A replay requires the same key, kind and request digest.",
  `The model digest covers ${MODEL_DIGEST_FIELDS.join(", ")} in that order. Model identity includes provider, model ID and base URL. Locale defaults to ja. Origin is a latitude and longitude pair when supplied. The selection digest covers ${SELECTION_DIGEST_FIELDS.join(", ")} in that order, using the validated selection.`,
  `Model replays return ${String(MODEL_REPLAY_OUTCOMES.pending.status)} with the original run and operation IDs while queued, ${String(MODEL_REPLAY_OUTCOMES.replayed.status)} with the original event stream after acceptance or settlement, and ${String(MODEL_REPLAY_OUTCOMES.void.status)} with the original wire error code after refusal. Model replay streams include ${MODEL_REPLAY_OUTCOMES.replayed.headers.join(", ")} (v1 for the UI message stream).`,
  `Refusal codes are ${Object.values(VOID_REPLAY_REASONS).map(({ wireCode }) => wireCode).join(", ")}, or ${VOID_REPLAY_FALLBACK.wireCode} with the persisted reason (unaccepted when absent). Only ${Object.values(VOID_REPLAY_REASONS).filter(({ carriesQuotaResetsAt }) => carriesQuotaResetsAt).map(({ wireCode }) => wireCode).join(", ")} carry quota_resets_at, which uses the next UTC midnight at replay time.`,
  `Selection replays return ${String(SELECTION_REPLAY_OUTCOMES.settled.status)} with the original one-shot event stream after settlement and ${String(SELECTION_REPLAY_OUTCOMES.void.status)} with ${SELECTION_REPLAY_OUTCOMES.void.wireCode} after refusal. A same-key retry of a pending selection resumes it when the execution lane is idle and can return the settled result. Selection turns have no run ID. A foreign session, or a missing session on selection, receives ${String(OWNERSHIP_REFUSAL.status)} with \`detail: "${OWNERSHIP_REFUSAL.body.detail}"\`.`,
  `A ${String(SELECTION_REPLAY_OUTCOMES.pending.status)} ${SELECTION_REPLAY_OUTCOMES.pending.wireCode} response has three causes:\n\n- Conflict: ${TURN_IN_FLIGHT_CAUSES.conflict}.\n- Blocked: ${TURN_IN_FLIGHT_CAUSES.blocked}.\n- Pending selection: ${TURN_IN_FLIGHT_CAUSES.selectionPending}.`,
].join("\n\n");
