/**
 * `DeferredAuthDrawer` — the save-triggered deferred Neon Auth drawer.
 * A guest who saves their Itinerary is asked for an email magic link; once
 * signed in, the guest draft is claimed into the account idempotently. The
 * drawer is transport-free by contract: it receives two async callback props
 * (`onSendMagicLink`, `onClaimGuestDraft`) so it renders identically in
 * Storybook, Vitest, SSR, and the browser, and never imports `@neondatabase/auth`
 * or any oRPC transport.
 *
 * State machine: `SendPhase`/`ClaimPhase` reducers make the illegal states
 * unrepresentable — the double-submit guard is the in-flight lock plus the
 * `submitting` phase itself, and the idempotent claim cannot fire twice
 * because the signed-in flow starts it exactly once per mount.
 */

import { useEffect, useReducer, useRef, useState } from "react";
import type { AuthStatusView } from "../../platform/ports";
import { Button } from "../../components/ui/Button";
import { Dialog } from "../../components/ui/Dialog";
import { TextInput } from "../../components/ui/Field";
import { StateNotice } from "../../components/ui/StateNotice";
import { validateEmail, type EmailErrorKey } from "./lib/email";
import { type DeferredAuthLabels, deferredAuthLabels } from "./lib/labels";
import { IDLE_SEND_PHASE, NO_CLAIM_PHASE, claimReducer, isSendBusy, sendReducer } from "./lib/auth-drawer-reducer";

export type DeferredAuthDrawerProps = Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Saved-route title for context copy — display only. */
  routeTitle?: string;
  authStatus: AuthStatusView;
  onSendMagicLink: (email: string) => Promise<void>;
  onClaimGuestDraft: () => Promise<void>;
  labels?: Partial<DeferredAuthLabels>;
  initialEmail?: string;
}>;

function errorText(key: EmailErrorKey | null, labels: DeferredAuthLabels): string | undefined {
  if (key === null) return undefined;
  return key === "email_required" ? labels.emailRequiredError : labels.emailInvalidError;
}

function SentActions({ labels, busy, onResend, onEdit }: Readonly<{ labels: DeferredAuthLabels; busy: boolean; onResend: () => void; onEdit: () => void }>) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" loading={busy} onClick={onResend}>{labels.resendLabel}</Button>
      <Button variant="ghost" disabled={busy} onClick={onEdit}>{labels.changeEmailLabel}</Button>
    </div>
  );
}

function SentConfirmation({ email, labels, busy, onResend, onEdit }: Readonly<{ email: string; labels: DeferredAuthLabels; busy: boolean; onResend: () => void; onEdit: () => void }>) {
  return (
    <div className="flex flex-col gap-3">
      <StateNotice state="empty" title={labels.sentHeading} hint={`${labels.sentBody} ${email}`} />
      <SentActions labels={labels} busy={busy} onResend={onResend} onEdit={onEdit} />
    </div>
  );
}

function SendErrorNotice({ labels, onRetry }: Readonly<{ labels: DeferredAuthLabels; onRetry: () => void }>) {
  return <StateNotice state="error" title={labels.sendErrorTitle} hint={labels.sendErrorHint} retryLabel={labels.retryLabel} onRetry={onRetry} />;
}

function EmailForm({ email, labels, busy, validationError, onEmailChange, onSubmit }: Readonly<{ email: string; labels: DeferredAuthLabels; busy: boolean; validationError: string | undefined; onEmailChange: (next: string) => void; onSubmit: () => void }>) {
  return (
    <form aria-label={labels.drawerTitle} noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }} className="flex flex-col gap-4">
      <TextInput label={labels.emailLabel} type="email" inputMode="email" autoComplete="email" placeholder={labels.emailPlaceholder} value={email} loading={busy} error={validationError} onChange={(event) => { onEmailChange(event.target.value); }} />
      <Button variant="primary" type="submit" loading={busy}>{busy ? labels.sendingLabel : labels.submitLabel}</Button>
    </form>
  );
}

type SendDispatch = (event: Parameters<typeof sendReducer>[1]) => void;
interface BusyRef { current: boolean }

async function settleSend(inFlight: BusyRef, dispatch: SendDispatch, verdict: { email: string }, onSendMagicLink: (email: string) => Promise<void>) {
  try {
    await onSendMagicLink(verdict.email);
    dispatch({ type: "send_succeeded", email: verdict.email });
  } catch {
    dispatch({ type: "send_failed", email: verdict.email });
  } finally {
    inFlight.current = false;
  }
}

type SendContext = Readonly<{ inFlight: BusyRef; dispatch: SendDispatch; setInvalid: (key: EmailErrorKey | null) => void; onSendMagicLink: (email: string) => Promise<void> }>;

async function startSend(ctx: SendContext, rawEmail: string) {
  if (ctx.inFlight.current) return;
  const verdict = validateEmail(rawEmail);
  ctx.setInvalid(verdict.ok ? null : verdict.error);
  if (!verdict.ok) return;
  ctx.inFlight.current = true;
  ctx.dispatch({ type: "send_started" });
  await settleSend(ctx.inFlight, ctx.dispatch, verdict, ctx.onSendMagicLink);
}

function useSendFlow(initialEmail: string | undefined, onSendMagicLink: (email: string) => Promise<void>) {
  const [email, setEmail] = useState(initialEmail ?? "");
  const [invalid, setInvalid] = useState<EmailErrorKey | null>(null);
  const [phase, dispatch] = useReducer(sendReducer, IDLE_SEND_PHASE);
  const inFlight = useRef(false);
  const send = (rawEmail: string) => startSend({ inFlight, dispatch, setInvalid, onSendMagicLink }, rawEmail);
  return { email, setEmail, invalid, setInvalid, phase, inFlight, send, dispatch };
}

type SendFlow = ReturnType<typeof useSendFlow>;

/* Retry and resend always act on the recipient the phase already carries —
 * `sent`/`resending`/`error` all hold the normalized email, so there is no
 * branch back to the raw input: re-sending a normalized recipient is the
 * idempotent operation. */
function resend(flow: SendFlow, recipient: string): void {
  void flow.send(recipient);
}

function SentPhase({ flow, labels, email }: Readonly<{ flow: SendFlow; labels: DeferredAuthLabels; email: string }>) {
  return <SentConfirmation email={email} labels={labels} busy={isSendBusy(flow.phase)} onResend={() => { resend(flow, email); }} onEdit={() => { flow.dispatch({ type: "edit_email" }); }} />;
}

function ErrorFormBody({ flow, labels, email }: Readonly<{ flow: SendFlow; labels: DeferredAuthLabels; email: string }>) {
  return (
    <div className="flex flex-col gap-4">
      <SendErrorNotice labels={labels} onRetry={() => { resend(flow, email); }} />
      <EmailForm email={flow.email} labels={labels} busy={isSendBusy(flow.phase)} validationError={errorText(flow.invalid, labels)} onEmailChange={(next) => { flow.setEmail(next); flow.setInvalid(null); }} onSubmit={() => { void flow.send(flow.email); }} />
    </div>
  );
}

function SignedOutBody({ flow, labels }: Readonly<{ flow: SendFlow; labels: DeferredAuthLabels }>) {
  if (flow.phase.status === "sent" || flow.phase.status === "resending") return <SentPhase flow={flow} labels={labels} email={flow.phase.email} />;
  if (flow.phase.status === "error") return <ErrorFormBody flow={flow} labels={labels} email={flow.phase.email} />;
  return <EmailForm email={flow.email} labels={labels} busy={isSendBusy(flow.phase)} validationError={errorText(flow.invalid, labels)} onEmailChange={(next) => { flow.setEmail(next); flow.setInvalid(null); }} onSubmit={() => { void flow.send(flow.email); }} />;
}

function SignedOutFlow({ labels, initialEmail, onSendMagicLink }: Readonly<{ labels: DeferredAuthLabels; initialEmail: string | undefined; onSendMagicLink: (email: string) => Promise<void> }>) {
  const flow = useSendFlow(initialEmail, onSendMagicLink);
  return <SignedOutBody flow={flow} labels={labels} />;
}

type ClaimDispatch = (event: Parameters<typeof claimReducer>[1]) => void;

async function settleClaim(inFlight: BusyRef, dispatch: ClaimDispatch, onClaimGuestDraft: () => Promise<void>) {
  try {
    await onClaimGuestDraft();
    dispatch({ type: "claim_succeeded" });
  } catch {
    dispatch({ type: "claim_failed" });
  } finally {
    inFlight.current = false;
  }
}

async function startClaim(inFlight: BusyRef, dispatch: ClaimDispatch, onClaimGuestDraft: () => Promise<void>) {
  if (inFlight.current) return;
  inFlight.current = true;
  dispatch({ type: "claim_started" });
  await settleClaim(inFlight, dispatch, onClaimGuestDraft);
}

function useClaimFlow(onClaimGuestDraft: () => Promise<void>) {
  const [phase, dispatch] = useReducer(claimReducer, NO_CLAIM_PHASE);
  const inFlight = useRef(false);
  const claim = () => startClaim(inFlight, dispatch, onClaimGuestDraft);
  return { phase, claim };
}

function ClaimedConfirmation({ labels }: Readonly<{ labels: DeferredAuthLabels }>) {
  return <StateNotice state="empty" title={labels.claimedHeading} hint={labels.claimedBody} />;
}

function ClaimingView({ labels }: Readonly<{ labels: DeferredAuthLabels }>) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-body text-ink">{labels.claimBody}</p>
      <StateNotice state="loading" label={labels.claimingLabel} rows={2} />
    </div>
  );
}

function ClaimErrorNotice({ labels, onRetry }: Readonly<{ labels: DeferredAuthLabels; onRetry: () => void }>) {
  return <StateNotice state="error" title={labels.claimErrorTitle} hint={labels.claimErrorHint} retryLabel={labels.retryLabel} onRetry={onRetry} />;
}

function SignedInBody({ phase, labels, claim }: Readonly<{ phase: ReturnType<typeof useClaimFlow>["phase"]; labels: DeferredAuthLabels; claim: () => Promise<void> }>) {
  if (phase.status === "claimed") return <ClaimedConfirmation labels={labels} />;
  if (phase.status === "error") return <ClaimErrorNotice labels={labels} onRetry={() => { void claim(); }} />;
  return <ClaimingView labels={labels} />;
}

function SignedInFlow({ labels, onClaimGuestDraft }: Readonly<{ labels: DeferredAuthLabels; onClaimGuestDraft: () => Promise<void> }>) {
  const { phase, claim } = useClaimFlow(onClaimGuestDraft);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void claim();
  }, [claim]);
  return <SignedInBody phase={phase} labels={labels} claim={claim} />;
}

function DrawerBody({ authStatus, labels, initialEmail, onSendMagicLink, onClaimGuestDraft }: Readonly<{ authStatus: AuthStatusView; labels: DeferredAuthLabels; initialEmail: string | undefined; onSendMagicLink: (email: string) => Promise<void>; onClaimGuestDraft: () => Promise<void> }>) {
  if (authStatus.status === "pending") return <StateNotice state="loading" label={labels.checkingAuthLabel} rows={2} />;
  if (authStatus.status === "signed_in") return <SignedInFlow labels={labels} onClaimGuestDraft={onClaimGuestDraft} />;
  return <SignedOutFlow labels={labels} initialEmail={initialEmail} onSendMagicLink={onSendMagicLink} />;
}

export function DeferredAuthDrawer({ open, onOpenChange, routeTitle, authStatus, onSendMagicLink, onClaimGuestDraft, labels, initialEmail }: DeferredAuthDrawerProps) {
  const copy = deferredAuthLabels(labels);
  const description = routeTitle === undefined ? copy.saveHint : `${copy.saveHint} ${routeTitle}`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={copy.drawerTitle} description={description} closeLabel={copy.closeLabel}>
      <DrawerBody authStatus={authStatus} labels={copy} initialEmail={initialEmail} onSendMagicLink={onSendMagicLink} onClaimGuestDraft={onClaimGuestDraft} />
    </Dialog>
  );
}
