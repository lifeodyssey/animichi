import type { ReactElement } from "react";
import { SenbonToriiWelcome } from "./field-walk/SenbonToriiWelcome";

/** Static, system-themed splash; dismissal is driven by CSS, never a JS timer.
 * `hold` marks the index route; CSS applies the extended hold only when the
 * initial viewport is mobile, where `/` hands off until chat paints and releases
 * it. Desktop gets the plain dismissal and stays on the clickable doorway.
 *
 * FE-T3B (2026-12-21): the visual body is now the Kyoto Washi over-shoulder
 * Senbon Torii (千本鳥居) welcome — the inline-vector vermilion gate tunnel
 * converging into the crisp あにみち wordmark over its own 0.9s deterministic
 * phase clock. The dismissal contract is unchanged: the `.app-splash` CSS
 * animation owns when the whole layer lifts; the welcome inside owns only how
 * it reads while it is up. Reduced-motion readers get the settled frame
 * instantly, per the welcome's own contract. */
export function Splash({ hold = false }: { readonly hold?: boolean }): ReactElement {
  return (
    <div className="app-splash" data-splash="static" data-splash-hold={hold ? "handoff" : undefined} aria-hidden="true">
      <div className="absolute inset-0">
        <SenbonToriiWelcome />
      </div>
    </div>
  );
}
