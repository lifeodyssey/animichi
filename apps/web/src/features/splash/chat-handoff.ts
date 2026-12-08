import { useEffect } from "react";
import { SPLASH_MOBILE_HANDOFF_ATTRIBUTE } from "./splash-release";

/**
 * Mobile enters chat on the first client effect with no dwell timer. Desktop
 * stays on the doorway until its CTA is activated. The splash stays up for the
 * mobile hand-off until chat paints and releases it (see `splash-release.ts`).
 *
 * `when` is the arrival decision (`index-arrival.ts`): the mark says the initial
 * viewport is mobile, this says whether this visitor still wants chat. It is a
 * dependency, not a guard, so a decision that only resolves after the auth and
 * saved-route reads arrive still hands off on the frame it resolves.
 *
 * The doorway summary still renders server-side (features/seo/DoorwaySummary),
 * so crawlers, share previews, and desktop visitors get a real page.
 */
export function useChatHandoff(enter: () => void, when: boolean): void {
  useEffect(() => {
    if (when && document.documentElement.hasAttribute(SPLASH_MOBILE_HANDOFF_ATTRIBUTE)) enter();
  }, [enter, when]);
}
