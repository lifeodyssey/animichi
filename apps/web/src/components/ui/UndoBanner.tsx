/**
 * Washi `UndoBanner` — the 6-second undo bar for itinerary mutations
 * (ADR-0012: the undo window is `UNDO_WINDOW_MS = 6000` in the session
 * module; the banner is its visual face). It announces itself through
 * `role="status"` with a polite live region, drains a fuse that mirrors the
 * remaining window in real time, and leaves reduced-motion readers a static
 * full bar — the fuse is progress decoration, the Undo button is the action.
 */

import { useEffect } from "react";
import "./ui.css";
import { cn } from "../../lib/utils";

export const UNDO_WINDOW_MS = 6000;

export type UndoBannerProps = Readonly<{
  /** What is being undone, in the user's language — announced to the reader. */
  message: string;
  onUndo: () => void;
  /** Called once the window closes without an undo — commit point. */
  onExpire: () => void;
  undoLabel?: string;
  /** Test and story seam: the window length in milliseconds. */
  windowMs?: number;
  className?: string;
}>;

function fuseStyle(windowMs: number): Readonly<{ animationDuration: string }> {
  return { animationDuration: `${String(windowMs)}ms` };
}

function useUndoExpiry(windowMs: number, onExpire: () => void): void {
  useEffect(() => {
    const timer = setTimeout(onExpire, windowMs);
    return () => { clearTimeout(timer); };
  }, [windowMs, onExpire]);
}

/** Inline style carries only the fuse duration — a data value (ms), never a
 * design token; every visual property comes from the token utilities. */
export function UndoBanner({ message, onUndo, onExpire, undoLabel = "元に戻す", windowMs = UNDO_WINDOW_MS, className }: UndoBannerProps) {
  useUndoExpiry(windowMs, onExpire);
  const fuse = <span aria-hidden="true" className="ui-undo-countdown h-0.5 w-16 shrink rounded-full bg-separator max-sm:hidden" style={fuseStyle(windowMs)} />;
  const undoButton = <button type="button" onClick={onUndo} className="ui-tap v4-focus-ring shrink-0 rounded-full bg-inari px-4 text-caption font-semibold text-on-inari active:bg-inari-pressed">{undoLabel}</button>;
  return (
    <div role="status" aria-live="polite" className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-hairline bg-surface py-1 pl-4 pr-1 text-caption text-ink sm:rounded-full", className)}>
      <span className="min-w-0 flex-1 break-words">{message}</span>{fuse}{undoButton}
    </div>
  );
}
