/**
 * The drawer's send-flow state machine as a pure reducer. Illegal states
 * are unrepresentable: a `sent` state always carries the normalized email
 * it confirms, an `error` always knows which action failed, and `submitting`
 * is a distinct state so the UI never has to guess whether a send is in
 * flight — the double-submit guard reads it directly.
 *
 * Claim state is separate by design: the guest draft claim is idempotent
 * and belongs to the signed-in branch, so concurrent send/claim phases can
 * never collide inside one union.
 */

export type SendPhase = Readonly<
  | { status: "idle" }
  | { status: "submitting" }
  | { status: "sent"; email: string }
  | { status: "resending"; email: string }
  | { status: "error"; failedAction: "send"; email: string }
>;

export type SendEvent = Readonly<
  | { type: "send_started" }
  | { type: "send_succeeded"; email: string }
  | { type: "send_failed"; email: string }
  | { type: "edit_email" }
  | { type: "reset" }
>;

export const IDLE_SEND_PHASE: SendPhase = { status: "idle" };

/** A send is in flight — submit must be refused, buttons disabled. */
export function isSendBusy(phase: SendPhase): boolean {
  return phase.status === "submitting" || phase.status === "resending";
}

/** Resend keeps the confirmation visible: `sent` becomes `resending` with
 * the same recipient instead of flashing the empty email form. */
export function sendReducer(phase: SendPhase, event: SendEvent): SendPhase {
  if (event.type === "reset" || event.type === "edit_email") return IDLE_SEND_PHASE;
  if (event.type === "send_started") return sendStartedPhase(phase);
  if (event.type === "send_succeeded") return { status: "sent", email: event.email };
  return { status: "error", failedAction: "send", email: event.email };
}

function sendStartedPhase(phase: SendPhase): SendPhase {
  if (phase.status === "submitting" || phase.status === "resending") return phase;
  if (phase.status === "sent") return { status: "resending", email: phase.email };
  return { status: "submitting" };
}

export type ClaimPhase = Readonly<
  | { status: "none" }
  | { status: "claiming" }
  | { status: "claimed" }
  | { status: "error" }
>;

export type ClaimEvent = Readonly<
  | { type: "claim_started" }
  | { type: "claim_succeeded" }
  | { type: "claim_failed" }
  | { type: "reset" }
>;

export const NO_CLAIM_PHASE: ClaimPhase = { status: "none" };

/** The claim is idempotent: retry re-enters `claiming` from `error`, and a
 * repeated success or failure while already settled is a harmless no-op. */
export function claimReducer(phase: ClaimPhase, event: ClaimEvent): ClaimPhase {
  if (event.type === "reset") return NO_CLAIM_PHASE;
  if (event.type === "claim_started") return phase.status === "claiming" ? phase : { status: "claiming" };
  if (event.type === "claim_succeeded") return { status: "claimed" };
  return { status: "error" };
}
