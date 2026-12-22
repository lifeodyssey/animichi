/**
 * The Turnstile challenge contract shared by the workbench's inline widget
 * (`components/workbench/WorkbenchChallenge.tsx`) and the chat request
 * headers (`features/chat/session-headers.ts`): the attribute names the
 * widget binds, the site-key validation, and the dev fallback. Extracted
 * from the retired 3rd-gen `TurnstileGate` full-page gate in FE-T4 — the
 * gate's page chrome left with the legacy chat surface; these facts are the
 * part the v4 workbench actually consumes.
 */

import { currentRuntimeConfig } from "../runtime-config/provider";

/** Mandatory analytics attribution on every `cf-turnstile` element. */
export const TURNSTILE_ACTION = "turnstile-spin-v2";

/** Global the widget invokes with the solved token (`data-callback`). */
export const TURNSTILE_CALLBACK = "onAnimichiTurnstile";

/**
 * Globals for the two ways a token stops being usable: the challenge failed or
 * the loader never came up (`data-error-callback`), and the solved token aged
 * out (`data-expired-callback`). Both clear the store, so the next turn waits
 * for a fresh solve instead of sending a token the edge will reject.
 */
export const TURNSTILE_ERROR_CALLBACK = "onAnimichiTurnstileError";
export const TURNSTILE_EXPIRED_CALLBACK = "onAnimichiTurnstileExpired";

/**
 * The least intrusive of Turnstile's three appearances.
 *
 * Appearance controls visibility, separately from execution timing. `interaction-only`
 * solves silently and renders NOTHING unless Cloudflare actually decides a
 * human interaction is required. The full-viewport entry therefore stays
 * visually quiet unless Cloudflare actually asks for human interaction.
 */
export const TURNSTILE_APPEARANCE = "interaction-only";

/** A Turnstile site key is 24 characters; a secret is 35. */
const SITE_KEY_LENGTH = 24;

/**
 * Re-arm the widget after the edge rejected a token (403 `turnstile_required`).
 * A Turnstile token is single-use at siteverify, so a retry that reuses the
 * held token would be rejected again as `timeout-or-duplicate`.
 */
export function resetTurnstileWidget(): void {
  window.turnstile?.reset();
}

/**
 * Read the public site key, failing loudly on the wrong shape. A 35-character
 * value is the SECRET: pasting it into the public slot would ship it in the
 * client bundle, so that mistake must never reach a render.
 */
export function resolveTurnstileSiteKey(siteKey: string | undefined): string {
  const value = siteKey ?? "";
  if (value.length !== SITE_KEY_LENGTH) throw siteKeyError(value.length);
  return value;
}

/** Reports the offending LENGTH only — never the value itself. */
function siteKeyError(actualLength: number): Error {
  return new Error(
    `turnstileSiteKey must be ${String(SITE_KEY_LENGTH)} characters ` +
      `(got ${String(actualLength)}). ` +
      "A 35-character value is the Turnstile SECRET and must never reach the client.",
  );
}

export function currentTurnstileSiteKey(): string {
  return resolveTurnstileSiteKey(currentRuntimeConfig().turnstileSiteKey);
}

/**
 * Cloudflare's published always-passing TEST site key. Used only as the dev
 * fallback below, so `pnpm dev` and the E2E run exercise the real armed path
 * (issue #447) without anyone provisioning a widget.
 */
export const TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000AA";

/**
 * The site key to render with, or `undefined` when this build has none.
 *
 * An unconfigured PRODUCTION build renders no widget rather than crashing the
 * chat page; an unconfigured DEV build falls back to the test key, because the
 * edge now challenges every anonymous turn and a local page with no widget
 * could never answer. A present-but-wrong-length value still throws in both:
 * pasting the 35-char SECRET must never reach a render.
 */
export function configuredTurnstileSiteKey(
  siteKey: string | undefined = currentRuntimeConfig().turnstileSiteKey,
  dev: boolean = import.meta.env.DEV,
): string | undefined {
  if (siteKey !== undefined && siteKey.length > 0) return resolveTurnstileSiteKey(siteKey);
  if (__ANIMICHI_DEV_MOCK__) return undefined;
  return dev ? TURNSTILE_TEST_SITE_KEY : undefined;
}

declare global {
  interface Window {
    onAnimichiTurnstile?: (token: string) => void;
    onAnimichiTurnstileError?: () => void;
    onAnimichiTurnstileExpired?: () => void;
    onAnimichiTurnstileInteractive?: () => void;
    onAnimichiTurnstileInteractiveEnd?: () => void;
    turnstile?: import("../../features/chat/components/turnstile-sdk").TurnstileApi;
  }
}
