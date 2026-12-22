/**
 * `WorkbenchChallenge` — the anonymous challenge seam of the workbench. It
 * mounts the Turnstile widget inline (interaction-only, so it is invisible
 * unless Cloudflare actually asks for interaction) and remembers the solved
 * token in the shared token store the chat headers already read. Rendered
 * ONLY when all three hold: the deployment configures a site key, the auth
 * probe has SETTLED signed-out, and no unexpired token is held.
 *
 * The settled-only rule exists because the probe's first paint is
 * `pending`: mounting on that paint would fire the challenge script for a
 * signed-in visitor whose status simply has not landed yet — exactly the
 * cold-cache race the auth layer's negative cache makes common. Pending and
 * signed-in both render nothing; only a settled signed-out verdict arms the
 * widget, and settling signed-in unmounts it cleanly.
 */

import { useEffect, useMemo, useRef } from "react";
import { useTurnstileEmbed, type TurnstileConfig } from "../../features/chat/components/turnstile-sdk";
import { configuredTurnstileSiteKey, TURNSTILE_ACTION, TURNSTILE_APPEARANCE, TURNSTILE_CALLBACK, TURNSTILE_ERROR_CALLBACK, TURNSTILE_EXPIRED_CALLBACK } from "../../features/chat/components/TurnstileGate";
import { clearTurnstileToken, currentTurnstileToken, rememberTurnstileToken } from "../../lib/turnstile/token-store";
import { exchangeTurnstilePass, forgetTurnstilePass } from "../../lib/turnstile/pass-exchange";
import type { AuthStatusView } from "../../platform/ports";

const CHALLENGE_ATTRIBUTES = {
  "data-action": TURNSTILE_ACTION,
  "data-callback": TURNSTILE_CALLBACK,
  "data-error-callback": TURNSTILE_ERROR_CALLBACK,
  "data-expired-callback": TURNSTILE_EXPIRED_CALLBACK,
  "data-appearance": TURNSTILE_APPEARANCE,
  "data-size": "flexible",
} as const;

function widgetTheme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "night" ? "dark" : "light";
}

function unbindChallengeCallbacks(): void {
  window.onAnimichiTurnstile = undefined;
  window.onAnimichiTurnstileError = undefined;
  window.onAnimichiTurnstileExpired = undefined;
}

/* A solve is only the beginning: the single-use token verifies exactly
 * once, ever, so it must be exchanged for the durable pass cookie before
 * any request can ride it — every later anonymous call presents the
 * cookie, not the spent token. The token stays remembered until the
 * exchange confirms, because a failed exchange leaves it as the visitor's
 * only credential. */
function solvedChallenge(token: string): void {
  /* The exchange arms FIRST: `inFlightExchange` must exist synchronously
   * before the token store wakes the waiters parked in `awaitTurnstileToken`,
   * or one of them carries the same single-use token the verify POST is
   * spending — both verify once, and one of them 403s. */
  void exchangeTurnstilePass(token);
  rememberTurnstileToken(token);
}

/* The widget's own callbacks are the store's write path: a solve remembers
 * the token and starts the pass exchange; an error or expiry clears both
 * so the next turn waits for a fresh solve instead of riding a token the
 * edge will reject. */
function bindChallengeCallbacks(): () => void {
  const invalidate = (): void => { clearTurnstileToken(); forgetTurnstilePass(); };
  window.onAnimichiTurnstile = solvedChallenge;
  window.onAnimichiTurnstileError = invalidate;
  window.onAnimichiTurnstileExpired = invalidate;
  return unbindChallengeCallbacks;
}

function WorkbenchChallengeWidget({ siteKey }: Readonly<{ siteKey: string }>) {
  const ref = useRef<HTMLDivElement>(null);
  const theme = widgetTheme();
  const language = document.documentElement.lang === "zh" ? "zh-cn" : document.documentElement.lang || "ja";
  const config = useMemo<TurnstileConfig>(() => ({ sitekey: siteKey, action: TURNSTILE_ACTION, appearance: TURNSTILE_APPEARANCE, theme, language }), [siteKey, theme, language]);
  useTurnstileEmbed(ref, config, 0);
  useEffect(() => bindChallengeCallbacks(), []);
  return <div ref={ref} className="cf-turnstile" data-sitekey={siteKey} data-theme={theme} data-language={language} {...CHALLENGE_ATTRIBUTES} />;
}

/* The widget exists only for a SETTLED anonymous visitor with nothing
 * already solved: pending never arms it (the probe may land signed_in),
 * signed_in never arms it (an authenticated turn rides the bearer, not the
 * challenge), and a held token covers the window already. React unmounts
 * the widget when the status flips, so no detached widget keeps writing. */
function challengeNeeded(siteKey: string | undefined, authStatus: AuthStatusView): boolean {
  if (siteKey === undefined) return false;
  if (authStatus.status !== "signed_out") return false;
  return currentTurnstileToken() === undefined;
}

/** The anonymous challenge, or nothing when the turn needs none. */
export function WorkbenchChallenge({ authStatus }: Readonly<{ authStatus: AuthStatusView }>) {
  const siteKey = useMemo(() => configuredTurnstileSiteKey(), []);
  if (!challengeNeeded(siteKey, authStatus) || siteKey === undefined) return null;
  return <WorkbenchChallengeWidget siteKey={siteKey} />;
}
