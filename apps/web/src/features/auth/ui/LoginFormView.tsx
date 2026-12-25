import { useEffect, useId, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import type { Dict } from "../../../i18n/dictionaries";
import { useDict } from "../../../i18n/LocaleProvider";
import type { MagicLinkForm } from "./use-magic-link-form";

type Auth = Dict["auth"];
type Props = Readonly<{ form: MagicLinkForm; headingId?: string }>;

/* The email control wears the v4 wash input frame verbatim (`Field.tsx`'s
 * CONTROL_BASE shape): hairline border, surface ground, 44px floor via
 * `.ui-tap-input`, the double focus ring. 16px input text keeps iOS from
 * zooming the page on focus. */
const INPUT = "v4-focus-ring ui-tap-input block w-full rounded-xl border border-hairline bg-surface px-4 text-body text-ink placeholder:text-ink-secondary disabled:cursor-not-allowed disabled:opacity-50 read-only:bg-surface-subtle [&]:text-base";


/* Native buttons over the same v4 washi control shape as `ui/Button`, written
 * out here so the auth form never pulls the `@base-ui/react` module graph into
 * the landing `/` preload set (DeepSeek r1 measured +39,881 B on first load —
 * the dialog is the landing's one login door and it mounts inside doorway
 * code). `loading` folds into `disabled` and reports `aria-busy`, exactly as
 * the shared Button does. */
const CONTROL_BASE =
  "ui-tap inline-flex items-center justify-center gap-2 rounded-full px-5 py-2 text-body font-medium transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none v4-focus-ring select-none disabled:cursor-not-allowed disabled:opacity-50";
const PRIMARY = `${CONTROL_BASE} bg-inari text-on-inari hover:bg-inari-pressed active:bg-inari-pressed`;
const SECONDARY = `${CONTROL_BASE} border border-hairline bg-washi text-ink hover:bg-surface-subtle active:bg-surface-subtle`;
const GHOST = `${CONTROL_BASE} text-ink hover:bg-surface-subtle active:bg-surface-subtle`;

function spinnerRing(): string {
  return "h-4 w-4 shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin motion-reduce:animate-none opacity-70";
}

type NativeButtonProps = Readonly<{ type: "submit" | "button"; busy: boolean; disabled?: boolean; className?: string; onClick?: () => void; children: ReactNode }>;

function NativeButton({ type, busy, disabled, className, onClick, children }: NativeButtonProps) {
  return <button type={type} disabled={disabled === true || busy} aria-busy={busy || undefined} onClick={onClick} className={className}>
    {busy ? <span aria-hidden="true" className={spinnerRing()} /> : null}
    {children}
  </button>;
}

function feedbackFor(auth: Auth, form: MagicLinkForm): string | null {
  if (form.validation) return auth[form.validation];
  if (form.status === "not_configured") return auth.not_configured;
  if (form.status === "failed") return auth.send_failed;
  return typeof form.status === "object" ? form.status.error : null;
}

function FormHeading({ form, headingId, headingRef }: Props & Readonly<{ headingRef: RefObject<HTMLHeadingElement | null> }>) {
  const auth = useDict().auth, sent = form.sentEmail !== null;
  return <header className="grid gap-2 pr-9">
    <h2 ref={headingRef} id={headingId} tabIndex={-1} className="text-prose font-bold leading-9 text-ink outline-none">{sent ? auth.sent_title : auth.title}</h2>
    <p className="text-caption leading-6 text-ink-secondary">{sent ? auth.sent : auth.subtitle}</p>
  </header>;
}

type FieldProps = Props & Readonly<{ emailRef: RefObject<HTMLInputElement | null>; feedbackId: string }>;

function SentEmail({ email }: Readonly<{ email: string }>) {
  const auth = useDict().auth;
  return <div className="grid min-w-0 gap-2"><p className="text-caption leading-5 text-ink-secondary">{auth.sent_to}</p><p className="rounded-xl bg-inari-soft px-4 py-3 text-body font-semibold leading-7 text-ink [overflow-wrap:anywhere]">{email}</p></div>;
}

function EmailField({ form, emailRef, feedbackId }: FieldProps) {
  const auth = useDict().auth, id = useId();
  if (form.sentEmail !== null) return <SentEmail email={form.sentEmail} />;
  return <div className="grid min-w-0 gap-2">
    <label htmlFor={id} className="text-caption font-semibold leading-5 text-ink">{auth.email_label}</label>
    <input ref={emailRef} id={id} className={form.validation !== null ? `${INPUT} border-negative` : INPUT} type="email" name="email" autoComplete="email" inputMode="email" spellCheck={false} enterKeyHint="send" value={form.email} readOnly={form.status === "submitting"} aria-invalid={form.validation !== null} aria-describedby={form.validation ? feedbackId : undefined} placeholder={auth.email_placeholder} onChange={(event) => { form.setEmail(event.target.value); }} />
  </div>;
}

function SentActions({ form }: Props) {
  const auth = useDict().auth, busy = form.status === "submitting";
  return <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
    <NativeButton type="submit" busy={busy} className={SECONDARY}>{busy ? auth.resending : auth.resend}</NativeButton>
    <NativeButton type="button" busy={false} disabled={busy} onClick={form.editEmail} className={GHOST}>{auth.change_email}</NativeButton>
  </div>;
}

function FormActions({ form }: Props) {
  const auth = useDict().auth, busy = form.status === "submitting";
  if (form.sentEmail !== null) return <SentActions form={form} />;
  return <NativeButton type="submit" busy={busy} className={`${PRIMARY} w-full`}>{busy ? auth.submitting : auth.submit}</NativeButton>;
}

function DeliveryStatus({ form }: Props) {
  const auth = useDict().auth;
  if (form.status !== "sent") return null;
  return <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">{auth.sent}</span>;
}

function useDeliveryFocus(sentEmail: string | null) {
  const emailRef = useRef<HTMLInputElement>(null), headingRef = useRef<HTMLHeadingElement>(null), previous = useRef(sentEmail);
  useEffect(() => {
    if (previous.current === sentEmail) return;
    (sentEmail === null ? emailRef.current : headingRef.current)?.focus();
    previous.current = sentEmail;
  }, [sentEmail]);
  return { emailRef, headingRef };
}

/** Controlled presentation lets Storybook show delivery phases without sending email. */
export function LoginFormView(props: Props) {
  const auth = useDict().auth, { emailRef, headingRef } = useDeliveryFocus(props.form.sentEmail), feedbackId = useId(), feedback = feedbackFor(auth, props.form);
  return <form className="login-form grid min-w-0 gap-5 text-left" onSubmit={props.form.onSubmit} noValidate aria-label={auth.title}>
    <FormHeading {...props} headingRef={headingRef} /><EmailField {...props} emailRef={emailRef} feedbackId={feedbackId} />
    {feedback ? <p id={feedbackId} role="alert" className="text-caption leading-6 text-negative [overflow-wrap:anywhere]">{feedback}</p> : null}
    <FormActions form={props.form} />
    <p className="text-caption leading-6 text-ink-secondary">{props.form.sentEmail !== null ? auth.sent_hint : auth.magic_link_hint}</p>
    <DeliveryStatus {...props} />
  </form>;
}
