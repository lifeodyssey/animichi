import type { ModelAdmissionOutcome } from "../agent/admission/types.ts";
import { quotaResetsAt } from "../agent/intake/anonymous-message-allowance.ts";
import { budgetGuidanceResponse } from "../protect/cost-breaker.ts";
import { conversationNotFound, quotaExhausted, turnInFlight, userBudgetExhausted, userQuotaExhausted } from "./agent-turn-responses.ts";

/** The known daily-limit refusals, each naming the shared UTC-midnight rollover; unknown
 * reasons stay outside this table and surface as a bare `operation_refused`. */
function limitResponse(reason: string, resetsAt: string) {
  if (reason === "anonymous_budget_exhausted") return budgetGuidanceResponse();
  if (reason === "anonymous_quota_exhausted") return quotaExhausted(resetsAt);
  if (reason === "user_budget_exhausted") return userBudgetExhausted(resetsAt);
  if (reason === "user_quota_exhausted") return userQuotaExhausted(resetsAt);
  return undefined;
}

/** Public response semantics are projected from native admission outcomes, independently of execution. */
export function modelAdmissionResponse(outcome: ModelAdmissionOutcome, sessionId: string, now = Date.now()) {
  if (outcome.kind === "accepted" || outcome.kind === "replayed" || outcome.kind === "pending")
    return Response.json({ session_id: sessionId, run_id: outcome.operationId, operation_id: outcome.operationId, streaming: false }, { status: 202, headers: { "cache-control": "no-store" } });
  if (outcome.kind === "forbidden") return conversationNotFound();
  if (outcome.kind !== "rejected") return turnInFlight();
  // Both signed-in refusals name the shared UTC-midnight rollover, because both meters
  // (the per-user count and the shared cost pool) roll at the same instant.
  const limit = limitResponse(outcome.reason, quotaResetsAt(new Date(now).toISOString().slice(0, 10)));
  return limit ?? Response.json({ error: { code: "operation_refused", reason: outcome.reason } }, { status: 403 });
}
