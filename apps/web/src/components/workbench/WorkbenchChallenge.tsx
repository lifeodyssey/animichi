/**
 * `WorkbenchChallenge` — the anonymous challenge seam of the workbench. It
 * mounts the Turnstile widget inline (interaction-only, so it is invisible
 * unless Cloudflare actually asks for interaction) and remembers the solved
 * token in the shared token store the chat headers already read. Rendered
 * ONLY when all three hold: the deployment configures a site key, the
 * visitor is anonymous, and no unexpired token is held — an unconfigured
 * build pays nothing at all, and a signed-in visitor never sees it.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useTurnstileEmbed, type TurnstileConfig } from "../../features/chat/components/turnstile-sdk";
import { configuredTurnstileSiteKey, TURNSTILE_ACTION, TURNSTILE_APPEARANCE, TURNSTILE_CALLBACK, TURNSTILE_ERROR_CALLBACK, TURNSTILE_EXPIRED_CALLBACK } from "../../features/chat/components/TurnstileGate";
import { clearTurnstileToken, currentTurnstileToken, rememberTurnstileToken } from "../../lib/turnstile/token-store";
import { hasAuthSession } from "../../lib/auth/auth-session";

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

/* The widget's own callbacks are the store's write path: a solve remembers
 * the token; an error or expiry clears it so the next turn waits for a
 * fresh solve instead of riding a token the edge will reject. */
function bindChallengeCallbacks(): () => void {
  const invalidate = (): void => { clearTurnstileToken(); };
  window.onAnimichiTurnstile = (token) => { rememberTurnstileToken(token); };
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

function challengeNeeded(siteKey: string | undefined): boolean {
  if (siteKey === undefined) return false;
  if (hasAuthSession()) return false;
  return currentTurnstileToken() === undefined;
}

/** The anonymous challenge, or nothing when the turn needs none. */
export function WorkbenchChallenge() {
  const siteKey = useMemo(() => configuredTurnstileSiteKey(), []);
  const [needed] = useState(() => typeof window !== "undefined" && challengeNeeded(siteKey));
  if (!needed || siteKey === undefined) return null;
  return <WorkbenchChallengeWidget siteKey={siteKey} />;
}
