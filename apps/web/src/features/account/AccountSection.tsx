/**
 * `AccountSection` — the Neon Auth panel of the in-place Settings dialog
 * (FE-T3C). Pure props only: the host resolves auth state and owns the
 * sign-in/sign-out effects; this surface renders the three postures —
 * pending, signed-in (account label + sign-out) and guest (sign-in trigger)
 * — with 44px tap targets and the calm hairline posture of the rest of the
 * dialog.
 */

import "../../components/ui/ui.css";
import { cn } from "../../lib/utils";
import type { AccountCopyKey } from "./copy";

type Copy = Record<AccountCopyKey, string>;

export type AccountView =
  | { readonly kind: "pending" }
  | { readonly kind: "guest" }
  | { readonly kind: "signed_in"; readonly label: string | undefined };

export interface AccountSectionProps {
  readonly account: AccountView;
  readonly onSignIn?: () => void;
  readonly onSignOut?: () => void;
  /** True after a failed sign-out attempt: renders the failure notice and
   * keeps the visitor exactly where they are. */
  readonly signOutFailed?: boolean;
  readonly copy: Copy;
}

const ACTION = "ui-tap v4-focus-ring inline-flex items-center justify-center rounded-full border px-5 text-caption font-medium transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none";

function PendingRow({ copy }: Readonly<{ copy: Copy }>) {
  return <p role="status" className="flex min-h-[2.75rem] items-center text-caption text-ink-secondary">{copy.checkingAuth}</p>;
}

function SignOutButton({ onSignOut, copy }: Readonly<{ onSignOut?: () => void; copy: Copy }>) {
  if (onSignOut === undefined) return null;
  return <button type="button" onClick={onSignOut} className={cn(ACTION, "border-hairline bg-washi text-ink hover:bg-surface-subtle")}>{copy.signOutLabel}</button>;
}

function SignedInRow({ label, onSignOut, copy }: Readonly<{ label: string | undefined; onSignOut?: () => void; copy: Copy }>) {
  const identity = label === undefined ? null : <> · <span className="break-all">{label}</span></>;
  const text = <p className="min-w-0 text-body text-ink"><span className="text-caption text-ink-secondary">{copy.signedInAs}</span>{identity}</p>;
  return <div className="flex flex-wrap items-center justify-between gap-2">{text}<SignOutButton onSignOut={onSignOut} copy={copy} /></div>;
}

function SignInButton({ onSignIn, copy }: Readonly<{ onSignIn?: () => void; copy: Copy }>) {
  if (onSignIn === undefined) return null;
  return <button type="button" onClick={onSignIn} className={cn(ACTION, "border-transparent bg-inari text-on-inari hover:bg-inari-pressed")}>{copy.signInLabel}</button>;
}

function GuestRow({ onSignIn, copy }: Readonly<{ onSignIn?: () => void; copy: Copy }>) {
  return <div className="flex flex-col gap-1.5 md:flex-row md:items-center md:justify-between md:gap-3"><p className="text-caption text-ink-secondary">{copy.guestHint}</p><div className="shrink-0"><SignInButton onSignIn={onSignIn} copy={copy} /></div></div>;
}

function SignOutFailureNotice({ copy }: Readonly<{ copy: Copy }>) {
  return <p role="alert" className="text-caption text-negative">{copy.signOutFailed}</p>;
}

function AccountBody(props: AccountSectionProps) {
  if (props.account.kind === "pending") return <PendingRow copy={props.copy} />;
  if (props.account.kind === "signed_in") return <SignedInRow label={props.account.label} onSignOut={props.onSignOut} copy={props.copy} />;
  return <GuestRow onSignIn={props.onSignIn} copy={props.copy} />;
}

export function AccountSection(props: AccountSectionProps) {
  return (
    <section aria-label={props.copy.accountSection} className="flex flex-col gap-1.5">
      <h3 className="text-caption font-semibold text-ink">{props.copy.accountSection}</h3>
      <AccountBody {...props} />
      {props.signOutFailed === true ? <SignOutFailureNotice copy={props.copy} /> : null}
    </section>
  );
}
