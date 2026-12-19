import { useEffect } from "react";
import { useDict } from "../../i18n/LocaleProvider";
import type { Dict } from "../../i18n/dictionaries";
import type { DeferredReplayOutcome } from "../../features/chat/save/complete-deferred-save";
import { establishAuthSession } from "../../lib/auth/auth-session";
import { MainContent } from "../../lib/MainContent";
import { useAuthCallback } from "./use-auth-callback";
import type { AuthCallbackSession, AuthCallbackState } from "./use-auth-callback";

import type { SessionAdoptionOutcome } from "../../lib/auth/session-adoption";

type MessageState = Extract<AuthCallbackState, "pending" | "error">;

function CallbackMessage({ state, message }: Readonly<{ state: MessageState; message?: string }>) {
  const auth = useDict().auth;
  const role = state === "error" ? "alert" : "status";
  const text = state === "error" ? (message ?? "") : auth.callback_pending;
  return <p className="auth-callback__message" role={role}>{text}</p>;
}

type FailureProps = Readonly<{ auth: Dict["auth"]; session: AuthCallbackSession }>;

type ActionProps = Readonly<{ label: string; className: string; onClick: () => void }>;

function CallbackAction({ label, className, onClick }: ActionProps) {
  return <button type="button" className={className} onClick={onClick}>{label}</button>;
}

/**
 * The login succeeded but create-on-login did not. The intent is still on this
 * origin, so the visitor gets a retry here plus the explicit fallback — never a
 * silent "done" that lets the save reappear on some later login.
 */
function SaveFailure({ auth, session }: FailureProps) {
  return <div className="auth-callback__save-failed" role="alert">
    <p className="auth-callback__message">{auth.callback_save_failed}</p>
    <CallbackAction label={auth.callback_save_retry} className="auth-callback__retry" onClick={session.retrySave} />
    <CallbackAction label={auth.callback_save_skip} className="auth-callback__skip" onClick={session.dismissSave} />
  </div>;
}

/**
 * The claim did not land (#507 review P1-3). Same shape and classes as the
 * save failure above, deliberately: `apps/web` has no telemetry sink, so this
 * screen is the only real outlet, and reusing the designed surface keeps it a
 * variant rather than a new pattern (the design sync has no callback mock).
 * `nothing-adopted` gets its own copy — that is the cross-device case, where
 * the work is on the other browser and a retry here cannot reach it.
 */
function AdoptionFailure({ auth, session }: FailureProps) {
  const text = session.adoption === "nothing-adopted" ? auth.callback_adoption_missing : auth.callback_adoption_failed;
  return <div className="auth-callback__save-failed" role="alert">
    <p className="auth-callback__message">{text}</p>
    <CallbackAction label={auth.callback_adoption_retry} className="auth-callback__retry" onClick={session.retryAdoption} />
    <CallbackAction label={auth.callback_adoption_skip} className="auth-callback__skip" onClick={session.dismissAdoption} />
  </div>;
}

export interface AuthCallbackProps {
  /** Called once the callback is done. `notice` is `"save-failed"` when the
   * visitor is being sent to the return target with a failed deferred save
   * behind them, so the destination can surface it (#482 residual 2). */
  readonly onDone: (notice?: "save-failed") => void;
  /** #480 P1-2 ruling: when the login carried a BYOK deep-link (`next`), a
   * failed create-on-login replay must NOT strand the visitor here — the
   * intent is restored to storage for a later login, and navigation to the
   * return target still happens. Without a return intent, today's blocking
   * retry/skip surface is preserved. */
  readonly hasReturnIntent?: boolean;
  /** The login's return target named a chat session, so an adoption that moved
   * nothing is an anomaly rather than a normal no-op (#507 review P1-2). */
  readonly expectsAdoption?: boolean;
  readonly establish?: () => Promise<string | undefined>;
  readonly replay?: () => Promise<DeferredReplayOutcome>;
  readonly adopt?: (token: string) => Promise<SessionAdoptionOutcome>;
}

function shouldNavigate(state: AuthCallbackState, hasReturnIntent: boolean): boolean {
  return state === "done" || (state === "save-failed" && hasReturnIntent);
}

function useDoneEffect(state: AuthCallbackState, onDone: (notice?: "save-failed") => void, hasReturnIntent: boolean): void {
  useEffect(() => {
    if (shouldNavigate(state, hasReturnIntent)) onDone(state === "save-failed" ? "save-failed" : undefined);
  }, [state, onDone, hasReturnIntent]);
}

function CallbackBody({ session }: Readonly<{ session: AuthCallbackSession }>) {
  const auth = useDict().auth;
  if (session.state === "done") return null;
  if (session.state === "save-failed") return <SaveFailure auth={auth} session={session} />;
  if (session.state === "adoption-failed") return <AdoptionFailure auth={auth} session={session} />;
  return <CallbackMessage state={session.state} message={session.errorMessage} />;
}

/** `/auth/callback` body: redeems the session, replays a deferred save, then
 * hands control back to the route — unless that replay failed AND no return
 * intent is waiting (see `hasReturnIntent`). */
export function AuthCallback(
  { onDone, hasReturnIntent = false, expectsAdoption = false, establish = establishAuthSession, replay, adopt }: AuthCallbackProps,
) {
  const session = useAuthCallback(establish, replay, adopt, expectsAdoption);
  useDoneEffect(session.state, onDone, hasReturnIntent);
  return <MainContent><CallbackBody session={session} /></MainContent>;
}
