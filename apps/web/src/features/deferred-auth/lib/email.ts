/**
 * Pure email validation + normalization for the deferred-auth drawer,
 * deliberately consistent with the login wall's rules (`z.email()` under
 * the hood): empty input is a required-field error, a malformed address is
 * an invalid-format error, and a valid address is normalized to lowercase
 * trimmed form so the resend path never mails a different-looking duplicate.
 */

import { z } from "zod";

export type EmailErrorKey = "email_required" | "email_invalid";

export type EmailVerdict = Readonly<
  | { ok: true; email: string }
  | { ok: false; error: EmailErrorKey }
>;

const emailSchema = z.email();

export function validateEmail(input: string): EmailVerdict {
  const trimmed = input.trim();
  if (trimmed.length === 0) return { ok: false, error: "email_required" };
  if (!emailSchema.safeParse(trimmed).success) return { ok: false, error: "email_invalid" };
  return { ok: true, email: trimmed.toLowerCase() };
}
