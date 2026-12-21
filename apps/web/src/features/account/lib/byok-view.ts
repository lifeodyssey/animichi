/**
 * Pure helpers for the BYOK section of the in-place Settings dialog (FE-T3C):
 * the status the section renders, the validation-error mapping, and the
 * default-model rules. Everything here is a pure function over typed inputs —
 * no storage, no network — so the section's behavior is testable without a
 * browser, and the host wiring (`wire.ts`) owns every effect.
 *
 * The provider families and the validation vocabulary come from the one
 * credential adapter `lib/byok/byok-storage.ts`; this module only translates
 * them into the dialog's copy keys (ADR-0002 boundary discipline: validation
 * happens once, inside the adapter).
 */

import { BYOK_DEFAULT_MODEL } from "../../../lib/byok/byok-storage";
import type { ByokProvider, ByokSaveError } from "../../../lib/byok/byok-storage";
import type { AccountCopyKey } from "../copy";

/** The probe/validation failure vocabulary the section can surface. */
export type ByokFailureKind =
  | ByokSaveError
  | "credential_rejected"
  | "unreachable"
  | "requires_login"
  | "probe_failed";

/** The status a saved credential reports in the dialog. */
export type ByokCredentialStatus =
  | { readonly kind: "none" }
  | { readonly kind: "stored"; readonly vision: boolean | null }
  | { readonly kind: "valid"; readonly vision: boolean | null }
  | { readonly kind: "failed"; readonly failure: ByokFailureKind };

const FAILURE_COPY: Readonly<Record<ByokFailureKind, AccountCopyKey>> = {
  key_required: "errorKeyRequired",
  key_invalid: "errorKeyInvalid",
  model_required: "errorModelRequired",
  base_url_invalid: "errorBaseUrlInvalid",
  credential_rejected: "errorCredentialRejected",
  unreachable: "errorUnreachable",
  requires_login: "errorRequiresLogin",
  probe_failed: "errorProbeFailed",
};

/** The copy key for one failure; validation and probe failures share the slot. */
export function failureCopyKey(failure: ByokFailureKind): AccountCopyKey {
  return FAILURE_COPY[failure];
}

const KNOWN_DEFAULTS = new Set<string>(Object.values(BYOK_DEFAULT_MODEL));

export function defaultModelFor(provider: ByokProvider): string {
  return provider === "openai-compatible" ? "" : BYOK_DEFAULT_MODEL[provider];
}

/** Switching family pre-fills the named default unless the visitor typed
 * their own model name — a hand-entered value always survives the switch. */
export function modelAfterProviderSwitch(provider: ByokProvider, current: string): string {
  const untouched = current.trim() === "" || KNOWN_DEFAULTS.has(current);
  return untouched ? defaultModelFor(provider) : current;
}

/** The masked summary never echoes the key: presence, family and model only. */
export function providerCopyKey(provider: ByokProvider): AccountCopyKey {
  if (provider === "anthropic") return "providerAnthropic";
  return provider === "gemini" ? "providerGemini" : "providerOpenaiCompatible";
}
