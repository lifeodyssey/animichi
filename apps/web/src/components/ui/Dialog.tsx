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
 * gains a `pb-18` tail and, until the reader reaches the bottom, a soft
 * mask fade over it: overflow content dissolves gradually over its own
 * height instead of slicing mid-glyph against the footer. When nothing
 * overflows there is neither padding nor fade — a dialog that fits renders
 * every pixel at full opacity, and the padding itself can never tip a
 * fitting dialog into overflow. */
/* The desktop posture caps at 840px and never closer than 1rem to either
 * viewport edge: the settings dialog composes five sections plus the legal
 * footer and must fit WITHOUT overflow at 768×1024 and 1440×900 (Pixel QA
 * r2 caught the Account row washed out under the fade at a 780px cap). The scrollport inside owns whatever does not fit. `outline-none`
 * is safe here because the popup is ONLY programmatically focused as the
 * dialog's initial focus target (B1) — keyboard focus then moves strictly
 * inside it, where every interactive control carries `v4-focus-ring`. */
const POPUP_BASE =
  "fixed bottom-0 inset-x-0 z-50 flex max-h-[92dvh] flex-col bg-surface p-5 text-ink md:p-4 rounded-t-2xl shadow-postcard outline-none transition-opacity duration-[var(--v4-motion-enter)] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-none md:bottom-auto md:left-1/2 md:right-auto md:top-1/2 md:w-[min(32rem,calc(100vw-2rem))] md:max-h-[min(calc(100dvh-2rem),840px)] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl";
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

/** Whether the scrollport overflows its box, and whether the reader has
 * reached its bottom edge. The padding tail hangs off `overflowing` alone (so
 * toggling it can never feed back into the measure); the fade mask needs
 * both — a body that fits, or one scrolled to its end, shows no fade. */
type ScrollFade = Readonly<{ overflowing: boolean; atBottom: boolean }>;
type ScrollFadeSetter = React.Dispatch<React.SetStateAction<ScrollFade>>;
const FITTING: ScrollFade = { overflowing: false, atBottom: true };
/** Sub-pixel rounding slack, in CSS px, for the overflow and bottom tests. */
const SCROLL_SLACK_PX = 1;

function measureScrollFade(node: HTMLDivElement): ScrollFade {
  const overflowing = node.scrollHeight > node.clientHeight + SCROLL_SLACK_PX;
  return { overflowing, atBottom: node.scrollTop + node.clientHeight >= node.scrollHeight - SCROLL_SLACK_PX };
}

/** Keeps the previous object when nothing changed, so a scroll that does not
 * cross an edge never re-renders the dialog. */
function settleFade(prev: ScrollFade, next: ScrollFade): ScrollFade {
  return prev.overflowing === next.overflowing && prev.atBottom === next.atBottom ? prev : next;
}

/** Re-measures on mount, on every resize of the scrollport or of its direct
 * children (a section that grows), and on every scroll. */
function observeOverflow(node: HTMLDivElement, setFade: ScrollFadeSetter): () => void {
  const measure = () => { setFade((prev) => settleFade(prev, measureScrollFade(node))); };
  measure();
  const observer = new ResizeObserver(measure);
  for (const target of [node, ...Array.from(node.children)]) observer.observe(target);
  node.addEventListener("scroll", measure, { passive: true });
  return () => { observer.disconnect(); node.removeEventListener("scroll", measure); };
}

/** Watches the scrollport's own box and scroll position. A callback ref owns
 * the observer lifecycle: React hands it the mounted node directly (never
 * null on mount), so there is no assertion and no dead branch. */
function useOverflowing(): { readonly ref: (node: HTMLDivElement | null) => void; readonly fade: ScrollFade } {
  const [fade, setFade] = useState(FITTING);
  const cleanup = useRef<(() => void) | null>(null);
  const ref = useOverflowRef(cleanup, setFade);
  useEffect(() => () => { cleanup.current?.(); }, []);
  return { ref, fade };
}

/** The callback ref itself: detaches the previous observer, then attaches a
 * fresh one when React hands over the mounted scrollport node. */
function useOverflowRef(cleanup: React.RefObject<(() => void) | null>, setFade: ScrollFadeSetter): (node: HTMLDivElement | null) => void {
  return useCallback((node: HTMLDivElement | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (node !== null) cleanup.current = observeOverflow(node, setFade);
  }, [cleanup, setFade]);
}

/* `outline-none`: the scrollport is focused only programmatically, as the
 * dialog's initial focus target, and sits outside the tab order — a default
 * browser outline on the whole body would be noise, never a keyboard cue. */
const SCROLLPORT_BASE = "mt-1 min-h-0 overflow-y-auto outline-none focus:outline-none";

function scrollportClassOf(fade: ScrollFade): string {
  if (!fade.overflowing) return SCROLLPORT_BASE;
  return cn(SCROLLPORT_BASE, "pb-18", !fade.atBottom && SCROLLPORT_FADE);
}

function PinnedHeader({ title, description, closeLabel }: Readonly<{ title: string; description?: ReactNode; closeLabel: string }>) {
  const heading = <BaseDialog.Title className="font-display text-prose font-semibold text-ink">{title}</BaseDialog.Title>;
  return <div className="shrink-0">{heading}<Description>{description}</Description><CloseButton label={closeLabel} /></div>;
}

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The opener ref plus the `finalFocus` callback that returns WCAG 2.4.3
 * focus to it on close. */
function useOpenerFocus(): Readonly<{ opener: React.RefObject<HTMLElement | null>; finalFocus: () => HTMLElement | true }> {
  const opener = useRef<HTMLElement | null>(null);
  const finalFocus = useCallback(() => returnTargetOf(opener.current), []);
  return { opener, finalFocus };
}

function PopupBody({ title, description, closeLabel, className, footer, children }: Readonly<{ title: string; description?: ReactNode; closeLabel: string; className?: string; footer?: ReactNode; children: ReactNode }>) {
  const footerRow = footer === undefined ? null : <div className="mt-2 shrink-0 border-t-[length:var(--hairline)] border-hairline pt-2">{footer}</div>;
  const scrollport = useOverflowing();
  /* B1: the dialog opens with focus inside the panel, never the × — Base
   * UI's default resolution lands on the first focusable control, painting
   * the heavy double focus ring around the close button on every open
   * (Pixel QA r1), and programmatic focus DOES match `:focus-visible` in
   * Chromium so there is no CSS-only way out. `initialFocus={false}`
   * retires Base UI's initial-resolution effect wholesale (the trap and
   * Escape are untouched — they do not read it) and the
   * iso-layout effect below captures the opener, then focuses the
   * SCROLLPORT synchronously before first paint, so no ring ever appears;
   * `finalFocus` returns focus to that opener on close (C1). The scrollport, not the popup
   * element itself: focusing the popup — Base UI's floatingFocusElement —
   * feeds a focusout/restore focus ping-pong under jsdom whose promise
   * reactions starve the event loop at 100% CPU (the FE-T4 r2 vitest
   * hang); a child inside it escapes the floating-element self-focus
   * resonance with the identical user-facing outcome. The scrollport's
   * `tabIndex={-1}` keeps it out of the tab order, and every interactive
   * control inside keeps its `:focus-visible` ring. */
  const { opener, finalFocus } = useOpenerFocus();
  return (
    <BaseDialog.Popup initialFocus={false} finalFocus={finalFocus} tabIndex={-1} className={cn(POPUP_BASE, className)}>
      <PinnedHeader title={title} description={description} closeLabel={closeLabel} /><ScrollViewport scrollport={scrollport} opener={opener}>{children}</ScrollViewport>{footerRow}
    </BaseDialog.Popup>
  );
}

/** WCAG 2.4.3 return focus. A trigger-less controlled dialog (Settings, the
 * auth drawer) has no `domReference` for Base UI to fall back on, and Base
 * UI records the element focused before open only AFTER the scrollport has
 * already taken focus — so without this it returns focus to `<body>`. The
 * opener captured before the scrollport focus is the return target while it
 * is still connected; otherwise `true` hands back Base UI's default. */
function returnTargetOf(opener: HTMLElement | null): HTMLElement | true {
  return opener?.isConnected === true ? opener : true;
}

/** The element that held focus when the dialog mounted, unless that was the
 * page itself. */
function focusedOpenerOf(doc: Document): HTMLElement | null {
  const active = doc.activeElement;
  return active instanceof HTMLElement && active !== doc.body ? active : null;
}

/** The opener to keep: a focus already inside the scrollport is the dialog's
 * own (StrictMode re-runs the capture after the first run focused it), so it
 * never replaces the real opener recorded before. */
function openerOutside(node: HTMLElement, previous: HTMLElement | null): HTMLElement | null {
  const active = focusedOpenerOf(node.ownerDocument);
  return active === null || node.contains(active) ? previous : active;
}

type ScrollViewportProps = Readonly<{ scrollport: ReturnType<typeof useOverflowing>; opener: React.RefObject<HTMLElement | null>; children: ReactNode }>;

/** One callback ref for the scrollport's lifetime: memoized over the stable
 * observer ref so a parent re-render never detaches/reattaches the node and
 * rebuilds the ResizeObserver + scroll listener in `observeOverflow`. */
function useScrollportAttach(observerRef: (node: HTMLDivElement | null) => void): Readonly<{ attach: (node: HTMLDivElement | null) => void; scrollRef: React.RefObject<HTMLDivElement | null> }> {
  const scrollRef = useRef<HTMLDivElement>(null);
  const attach = useCallback((node: HTMLDivElement | null) => {
    observerRef(node);
    scrollRef.current = node;
  }, [observerRef, scrollRef]);
  return { attach, scrollRef };
}

function ScrollViewport({ scrollport, opener, children }: ScrollViewportProps) {
  const { attach, scrollRef } = useScrollportAttach(scrollport.ref);
  useIsoLayoutEffect(() => {
    const node = scrollRef.current;
    if (node === null) return;
    opener.current = openerOutside(node, opener.current);
    node.focus({ preventScroll: true });
  }, [opener, scrollRef]);
  return <div ref={attach} tabIndex={-1} className={scrollportClassOf(scrollport.fade)}>{children}</div>;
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
