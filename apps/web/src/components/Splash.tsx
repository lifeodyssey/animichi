import type { ReactElement } from "react";
import { welcomeFrameCopy } from "./field-walk/lib/welcome-copy";
import { WelcomeFrame } from "./field-walk/lib/welcome-frame";

/** Static, system-themed splash; dismissal is driven by CSS, never a JS timer.
 * `hold` marks the index route; CSS applies the extended hold only when the
 * initial viewport is mobile, where `/` hands off until chat paints and releases
 * it. Desktop gets the plain dismissal and stays on the clickable doorway.
 *
 * FE-T3B (2026-12-21): the visual body is the Kyoto Washi over-shoulder
 * Senbon Torii (千本鳥居) welcome — the inline-vector vermilion gate tunnel
 * and the crisp あにみち wordmark. Because the `.app-splash` dismissal in
 * globals.css lifts the layer far earlier than the welcome's own 900ms
 * clock, the splash renders `WelcomeFrame` directly at the settled
 * converged composition — legible from frame zero, and no truncated timer
 * ever runs behind the splash's back. The full timed convergence still
 * belongs to `SenbonToriiWelcome` (stories and future mounting points). */
function SplashWelcomeBody(): ReactElement {
  return (
    <div className="absolute inset-0">
      <WelcomeFrame phase="converged" copy={welcomeFrameCopy("ja")} />
    </div>
  );
}

function SplashAttributionFooter(): ReactElement {
  return (
    <div className="app-splash__footer">
      <span className="app-splash__bar" />
      <small>画像・座標:Anitabi (CC BY-NC-SA 4.0)</small>
    </div>
  );
}

export function Splash({ hold = false }: { readonly hold?: boolean }): ReactElement {
  return (
    <div className="app-splash" data-splash="static" data-splash-hold={hold ? "handoff" : undefined} aria-hidden="true">
      <SplashWelcomeBody />
      <SplashAttributionFooter />
    </div>
  );
}
