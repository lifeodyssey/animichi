/**
 * Controlled preview harness for the magic-link login dialog (FE-T4: rebuilt
 * on the v4-washi form after the 3rd-gen package primitives retired). The
 * form view is pure props over `MagicLinkForm`; this fixture drives every
 * delivery phase without contacting a provider.
 */

import { useCallback, useState } from "react";
import { LoginForm } from "../../src/features/auth/ui/LoginForm";
import { LoginFormView } from "../../src/features/auth/ui/LoginFormView";
import { LoginModalFrame } from "../../src/features/auth/ui/LoginModal";
import type { MagicLinkForm, ValidationKey } from "../../src/features/auth/ui/use-magic-link-form";

export type LoginPhase = "ready" | "sending" | "sent" | "resending" | "failed" | "resend-failed" | "unavailable";

export interface LoginModalPreviewProps {
  readonly phase?: LoginPhase;
  readonly email?: string;
  readonly startOpen?: boolean;
  readonly onSend?: () => void;
  readonly onClose?: () => void;
  readonly onSendCommitted?: () => void;
}

function statusOf(phase: LoginPhase): MagicLinkForm["status"] {
  if (phase === "sending" || phase === "resending") return "submitting";
  if (phase === "sent") return "sent";
  if (phase === "failed" || phase === "resend-failed") return "failed";
  if (phase === "unavailable") return "not_configured";
  return "idle";
}

function usePreviewSubmit(email: string, setValidation: (next: ValidationKey | null) => void, onSend: (() => void) | undefined): MagicLinkForm["onSubmit"] {
  return useCallback((event: { preventDefault: () => void }) => {
    event.preventDefault();
    if (!email.includes("@")) { setValidation("email_invalid"); return; }
    setValidation(null);
    onSend?.();
  }, [email, setValidation, onSend]);
}

function usePreviewForm(phase: LoginPhase, initialEmail: string, onSend: (() => void) | undefined): MagicLinkForm {
  const [currentPhase, setCurrentPhase] = useState(phase);
  const [email, setEmail] = useState(initialEmail);
  const [validation, setValidation] = useState<ValidationKey | null>(null);
  const sentEmail = currentPhase === "sent" || currentPhase === "resending" || currentPhase === "resend-failed" ? email : null;
  const editEmail = useCallback(() => { setCurrentPhase("ready"); setValidation(null); }, []);
  return { email, status: statusOf(currentPhase), validation, sentEmail, setEmail, onSubmit: usePreviewSubmit(email, setValidation, onSend), editEmail };
}

/** The dialog frame with the controlled form inside, optionally starting
 * closed behind a trigger so the open interaction is reviewable. */
export function LoginModalPreview({ phase = "ready", email = "", startOpen = true, onSend, onClose }: LoginModalPreviewProps) {
  const [open, setOpen] = useState(startOpen);
  const form = usePreviewForm(phase, email, onSend);
  const close = useCallback(() => { setOpen(false); onClose?.(); }, [onClose]);
  const modal = <LoginModalFrame open={open} onClose={close} headingId="story-login-heading"><LoginFormView form={form} headingId="story-login-heading" /></LoginModalFrame>;
  if (startOpen) return modal;
  return <><button type="button" onClick={() => { setOpen(true); }}>Open login</button>{modal}</>;
}

/** The live form hook behind the storybook auth boundary's not-configured
 * stub: submitting exercises the real validation and send failure path. */
export function LiveLoginPreview({ onClose }: LoginModalPreviewProps) {
  const [open, setOpen] = useState(true);
  const close = useCallback(() => { setOpen(false); onClose?.(); }, [onClose]);
  return <LoginModalFrame open={open} onClose={close} headingId="story-live-login-heading"><LoginForm headingId="story-live-login-heading" /></LoginModalFrame>;
}
