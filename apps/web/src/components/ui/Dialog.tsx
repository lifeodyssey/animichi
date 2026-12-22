/**
 * Washi `Dialog` — the accessible modal/drawer primitive built on
 * `@base-ui/react` Dialog (ADR-0012 §2), ready for `DeferredAuthDrawer` and
 * in-place Settings. Focus management, Escape dismissal and the modal focus
 * trap are Base UI's contract; this file owns only the Kyoto washi posture:
 * flat paper, hairline border, mobile bottom-sheet that becomes a centred
 * modal at the `md` fold. Enter/exit read the asymmetric motion tokens and
 * collapse to nothing under `prefers-reduced-motion`.
 *
 * The scrim consumes the repo's shared semantic `--color-overlay` token
 * (registered in `globals.css` as `bg-overlay`): the v4 token layer has no
 * scrim entry, and hardcoding a black alpha here would break the token law.
 */

import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import "./ui.css";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

export type DialogProps = Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Accessible name of the dialog — always visible as its heading. */
  title: string;
  description?: ReactNode;
  /** Accessible label of the built-in close control — localizable. */
  closeLabel?: string;
  /**
   * The activator element, when the dialog is user-triggered. It is
   * rendered inside this component's ONE `Dialog.Root` — a trigger living
   * outside the root throws Base UI error #79 and never opens anything, so
   * the API shape makes that mistake unrepresentable: there is no exported
   * standalone trigger part to misplace. Pass a `<Button>` or any element;
   * press handling is Base UI's.
   */
  trigger?: ReactNode;
  className?: string;
  /** Pinned footer under the scrollport — legal links and the like that must
   * stay visible no matter how long the body scrolls. */
  footer?: ReactNode;
  children: ReactNode;
}>;

export type DialogCloseProps = Readonly<{ children: ReactNode; className?: string }>;

const BACKDROP_CLASSES =
  "fixed inset-0 z-40 bg-overlay transition-opacity duration-[var(--v4-motion-exit)] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-none";

/* Bottom sheet on the small fold, centred modal at `md` and up — one popup,
 * two postures, chosen by width so the same dialog serves field and desk.
 * The popup is a flex column bounded by `max-h-[92dvh]`: the header row
 * (title, description, close) and the pinned footer stay fixed while the
 * content body between them owns the scrollport, so a long dialog scrolls
 * inside a clean rounded sheet. When the body overflows, the scrollport
 * gains a `pb-12` tail and a soft mask fade over it: overflow content
 * dissolves gradually over its own height instead of slicing mid-glyph
 * against the footer. When nothing overflows there is neither padding nor
 * fade — a dialog that fits renders every pixel at full opacity, and the
 * padding itself can never tip a fitting dialog into overflow. */
/* The desktop posture caps at 780px even on a taller viewport: the settings
 * dialog composes four sections plus the legal footer, and a taller cap lets
 * the sheet balloon past the fold (Pixel QA measured 842px at 1440×900 and
 * red-lit it). The scrollport inside owns whatever does not fit. `outline-none`
 * is safe here because the popup is ONLY programmatically focused as the
 * dialog's initial focus target (B1) — keyboard focus then moves strictly
 * inside it, where every interactive control carries `v4-focus-ring`. */
const POPUP_BASE =
  "fixed bottom-0 inset-x-0 z-50 flex max-h-[92dvh] flex-col border border-hairline bg-surface p-5 text-ink md:p-4 rounded-t-2xl shadow-none outline-none transition-opacity duration-[var(--v4-motion-enter)] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-none md:bottom-auto md:left-1/2 md:right-auto md:top-1/2 md:w-[min(32rem,calc(100vw-2rem))] md:max-h-[min(92dvh,780px)] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl";
/* The dissolve zone is deep enough that a control passing the pinned footer's
 * fold can never render as a crisp mid-control slice: whatever crosses the
 * edge visibly dissolves over 4.5rem of its own height, and the scrollport's
 * matching padding tail means the slice only ever happens INSIDE the fade. */
const SCROLLPORT_FADE = "[mask-image:linear-gradient(to_bottom,black_calc(100%-4.5rem),transparent)]";

export function DialogClose({ children, className }: DialogCloseProps) {
  return <BaseDialog.Close className={className}>{children}</BaseDialog.Close>;
}

function Trigger({ node }: Readonly<{ node: ReactNode | undefined }>) {
  if (node === undefined) return null;
  return <BaseDialog.Trigger render={node as React.ReactElement} />;
}

function CloseButton({ label }: Readonly<{ label: string }>) {
  return (
    <BaseDialog.Close aria-label={label} className="ui-tap-icon v4-focus-ring absolute right-2 top-2 flex items-center justify-center rounded-full text-ink-secondary active:bg-surface-subtle">
      <span aria-hidden="true">×</span>
    </BaseDialog.Close>
  );
}

function Description({ children }: Readonly<{ children: ReactNode }>) {
  if (children === undefined) return null;
  return <BaseDialog.Description className="mt-1 text-caption text-ink-secondary">{children}</BaseDialog.Description>;
}

/** Re-measures whether the observed node overflows its own box; the measure
 * runs once on mount and again on every resize of the scrollport. */
function observeOverflow(node: HTMLDivElement, setOverflowing: (value: boolean) => void): () => void {
  const measure = () => { setOverflowing(node.scrollHeight > node.clientHeight + 1); };
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(node);
  return () => { observer.disconnect(); };
}

/** Watches the scrollport's own box: true while content overflows it. Both
 * the fade mask and the padding tail hang off this one measurement, so they
 * always appear and disappear together. A callback ref owns the observer
 * lifecycle: React hands it the mounted node directly (never null on mount),
 * so there is no assertion and no dead branch. */
function useOverflowing(): { readonly ref: (node: HTMLDivElement | null) => void; readonly overflowing: boolean } {
  const [overflowing, setOverflowing] = useState(false);
  const cleanup = useRef<(() => void) | null>(null);
  const ref = useOverflowRef(cleanup, setOverflowing);
  useEffect(() => () => { cleanup.current?.(); }, []);
  return { ref, overflowing };
}

/** The callback ref itself: detaches the previous observer, then attaches a
 * fresh one when React hands over the mounted scrollport node. */
function useOverflowRef(cleanup: React.RefObject<(() => void) | null>, setOverflowing: (value: boolean) => void): (node: HTMLDivElement | null) => void {
  return useCallback((node: HTMLDivElement | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (node !== null) cleanup.current = observeOverflow(node, setOverflowing);
  }, [cleanup, setOverflowing]);
}

function scrollportClassOf(overflowing: boolean): string {
  if (overflowing) return cn("mt-1 min-h-0 overflow-y-auto pb-18", SCROLLPORT_FADE);
  return "mt-1 min-h-0 overflow-y-auto";
}

function PinnedHeader({ title, description, closeLabel }: Readonly<{ title: string; description?: ReactNode; closeLabel: string }>) {
  const heading = <BaseDialog.Title className="text-prose font-semibold text-ink">{title}</BaseDialog.Title>;
  return <div className="shrink-0">{heading}<Description>{description}</Description><CloseButton label={closeLabel} /></div>;
}

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function PopupBody({ title, description, closeLabel, className, footer, children }: Readonly<{ title: string; description?: ReactNode; closeLabel: string; className?: string; footer?: ReactNode; children: ReactNode }>) {
  const footerRow = footer === undefined ? null : <div className="mt-2 shrink-0 border-t border-hairline pt-2">{footer}</div>;
  const scrollport = useOverflowing();
  /* B1: the dialog opens with focus inside the panel, never the × — Base
   * UI's default resolution lands on the first focusable control, painting
   * the heavy double focus ring around the close button on every open
   * (Pixel QA r1), and programmatic focus DOES match `:focus-visible` in
   * Chromium so there is no CSS-only way out. `initialFocus={false}`
   * retires Base UI's initial-resolution effect wholesale (the trap,
   * Escape and return-focus are untouched — they do not read it) and the
   * iso-layout effect below focuses the SCROLLPORT synchronously before
   * first paint, so no ring ever appears. The scrollport, not the popup
   * element itself: focusing the popup — Base UI's floatingFocusElement —
   * feeds a focusout/restore focus ping-pong under jsdom whose promise
   * reactions starve the event loop at 100% CPU (the FE-T4 r2 vitest
   * hang); a child inside it escapes the floating-element self-focus
   * resonance with the identical user-facing outcome. The scrollport's
   * `tabIndex={-1}` keeps it out of the tab order, and every interactive
   * control inside keeps its `:focus-visible` ring. */
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <BaseDialog.Popup ref={popupRef} initialFocus={false} tabIndex={-1} className={cn(POPUP_BASE, className)}>
      <PinnedHeader title={title} description={description} closeLabel={closeLabel} /><ScrollViewport scrollport={scrollport}>{children}</ScrollViewport>{footerRow}
    </BaseDialog.Popup>
  );
}

/** The merged ref the scrollport needs: the overflow observer's probe and
 * the initial-focus target are the same element. */
function mergeScrollRef(scrollport: ReturnType<typeof useOverflowing>, scrollRef: React.RefObject<HTMLDivElement | null>): (node: HTMLDivElement | null) => void {
  return (node) => { scrollport.ref(node); scrollRef.current = node; };
}

function ScrollViewport({ scrollport, children }: Readonly<{ scrollport: ReturnType<typeof useOverflowing>; children: ReactNode }>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useIsoLayoutEffect(() => { scrollRef.current?.focus({ preventScroll: true }); }, []);
  return <div ref={mergeScrollRef(scrollport, scrollRef)} tabIndex={-1} className={scrollportClassOf(scrollport.overflowing)}>{children}</div>;
}

export function Dialog({ open, onOpenChange, title, description, closeLabel = "閉じる", trigger, className, footer, children }: DialogProps) {
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => { onOpenChange(next); }}>
      <Trigger node={trigger} />
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={BACKDROP_CLASSES} /><PopupBody title={title} description={description} closeLabel={closeLabel} className={className} footer={footer}>{children}</PopupBody>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
