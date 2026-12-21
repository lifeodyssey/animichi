/**
 * Washi `UndoBanner` — the 6-second undo bar for itinerary mutations
 * (ADR-0012: the undo window is `UNDO_WINDOW_MS = 6000` in the session
 * module; the banner is its visual face). It announces itself through
 * `role="status"` with a polite live region, drains a fuse that mirrors the
 * remaining window in real time, and leaves reduced-motion readers a static
 * full bar — the fuse is progress decoration, the Undo button is the action.
 *
 * The two outcomes are mutually exclusive for one banner lifetime: an undo
 * press settles the banner and clears the expiry timer (`onExpire` can never
 * fire afterwards), and expiry settles the banner and disables the Undo
 * button (`onUndo` can never fire afterwards). The countdown is armed once
 * per window: the effect keys on `windowMs` and the settled state only, and
 * the callbacks ride refs, so a parent re-render with a fresh inline closure
 * never postpones expiry.
 */

import { useEffect, useRef, useState } from "react";
import "./ui.css";
import { cn } from "../../lib/utils";

export const UNDO_WINDOW_MS = 6000;

type BannerState = "open" | "undone" | "expired";

export type UndoBannerProps = Readonly<{
  /** What is being undone, in the user's language — announced to the reader. */
  message: string;
  onUndo: () => void;
  /** Called once the window closes without an undo — commit point. */
  onExpire: () => void;
  undoLabel?: string;
  /** Test and story seam: the window length in milliseconds. */
  windowMs?: number;
  /** A disabled banner keeps its window visuals but can never undo — the host surface is itself disabled. */
  disabled?: boolean;
  className?: string;
}>;

function fuseStyle(windowMs: number): Readonly<{ animationDuration: string }> {
  return { animationDuration: `${String(windowMs)}ms` };
}

/* The effect's dependency array is deliberately narrow (`windowMs` and the
 * settled state): the callback rides a ref updated every render, so a new
 * `onExpire` identity mid-window keeps the SAME pending timeout and the
 * countdown fires on the original schedule. */
function useUndoExpiry(windowMs: number, state: BannerState, settle: (next: BannerState) => void, expireRef: Readonly<{ current: () => void }>): void {
  useEffect(() => {
    if (state !== "open") return undefined;
    const timer = setTimeout(() => { settle("expired"); expireRef.current(); }, windowMs);
    return () => { clearTimeout(timer); };
  }, [windowMs, state, settle, expireRef]);
}

function useLatestRef<T>(value: T): Readonly<{ current: T }> {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/** Inline style carries only the fuse duration — a data value (ms), never a
 * design token; every visual property comes from the token utilities. */
export function usePressUndo(disabled: boolean, setState: (next: BannerState) => void, undoRef: Readonly<{ current: () => void }>): () => void {
  return () => {
    if (disabled) return;
    setState("undone");
    undoRef.current();
  };
}

export function UndoBanner({ message, onUndo, onExpire, undoLabel = "元に戻す", windowMs = UNDO_WINDOW_MS, disabled = false, className }: UndoBannerProps) {
  const [state, setState] = useState<BannerState>("open");
  useUndoExpiry(windowMs, state, setState, useLatestRef(onExpire));
  const pressUndo = usePressUndo(disabled, setState, useLatestRef(onUndo));
  return <BannerBody message={message} undoLabel={undoLabel} state={state} windowMs={windowMs} disabled={disabled} className={className} onPressUndo={pressUndo} />;
}

function BannerBody({ message, undoLabel, state, windowMs, disabled, className, onPressUndo }: Readonly<{ message: string; undoLabel: string; state: BannerState; windowMs: number; disabled: boolean; className?: string; onPressUndo: () => void }>) {
  const fuseClass = state === "open" ? "ui-undo-countdown h-0.5 w-16 shrink rounded-full bg-separator max-sm:hidden" : "h-0.5 w-16 shrink rounded-full bg-separator max-sm:hidden";
  const fuse = <span aria-hidden="true" className={fuseClass} style={fuseStyle(windowMs)} />;
  const undoButton = <button type="button" disabled={state !== "open" || disabled} onClick={onPressUndo} className="ui-tap v4-focus-ring shrink-0 rounded-full bg-inari px-4 text-caption font-semibold text-on-inari active:bg-inari-pressed disabled:cursor-not-allowed disabled:opacity-50">{undoLabel}</button>;
  return (
    <div role="status" aria-live="polite" className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-hairline bg-surface py-1 pl-4 pr-1 text-caption text-ink sm:rounded-full", className)}>
      <span className="min-w-0 flex-1 break-words">{message}</span>{fuse}{undoButton}
    </div>
  );
}
