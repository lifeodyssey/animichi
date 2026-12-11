import { useEffect } from "react";

/**
 * Owner 2026-08-23: the mobile index splash is released by an event, not a
 * clock — "the destination has painted", never "enough time has passed".
 *
 * Two document-level marks drive it, both read by CSS in globals.css so the
 * dismissal itself stays a CSS step-end keyframe (no second JS timer):
 *
 * - `data-splash-mobile-handoff` is stamped by a pre-hydration inline script
 *   when the initial viewport is mobile. It locks the splash and navigation to
 *   the same initial classification even if the viewport later changes.
 * - `data-splash-release` is stamped by the destination route's first commit.
 *   It shortens the hold back to the plain delay, which has long since elapsed,
 *   so the splash clears on the very frame the destination paints.
 *
 * Direction of the dependency: routes (UI) import this feature; the splash
 * component never imports a route. Nothing here runs during render, so SSR
 * emits no mark and hydration has nothing to mismatch on.
 */
export const SPLASH_SCRIPTING_ATTRIBUTE = "data-splash-scripting";

export const SPLASH_MOBILE_HANDOFF_ATTRIBUTE = "data-splash-mobile-handoff";

export const SPLASH_RELEASE_ATTRIBUTE = "data-splash-release";

export const MOBILE_CHAT_BREAKPOINT_PX = 640;

export const MOBILE_CHAT_QUERY = `(max-width: ${String(MOBILE_CHAT_BREAKPOINT_PX)}px)`;

/** Pre-hydration marks keep the initial viewport decision stable. The scripting
 *  attribute is the once-per-document guard: TanStack's head pipeline re-appends
 *  the head scripts on client transitions, so the browser re-executes this
 *  script, and without the guard a later run would reclassify a desktop visitor
 *  who narrowed the window into the mobile hand-off (#1938). The classification
 *  is therefore frozen at the first paint's viewport, exactly as CSS and
 *  navigation rely on it. */
export const SPLASH_SCRIPTING_MARK_SCRIPT =
  `if(!document.documentElement.hasAttribute("${SPLASH_SCRIPTING_ATTRIBUTE}")){document.documentElement.setAttribute("${SPLASH_SCRIPTING_ATTRIBUTE}","");if(window.matchMedia&&window.matchMedia(${JSON.stringify(MOBILE_CHAT_QUERY)}).matches)document.documentElement.setAttribute("${SPLASH_MOBILE_HANDOFF_ATTRIBUTE}","");}`;

/**
 * Called by the route the splash is covering for; releasing it is its job.
 * `when` is for a route that is only the destination on some arrivals: the
 * index route stays covered while it is still deciding to hand off to chat, and
 * releases the moment it decides the home list is where the visitor lands.
 */
export function useSplashRelease(when = true): void {
  useEffect(() => {
    if (!when) return;
    const root = document.documentElement;
    root.setAttribute(SPLASH_RELEASE_ATTRIBUTE, "");
    return () => { root.removeAttribute(SPLASH_RELEASE_ATTRIBUTE); };
  }, [when]);
}
