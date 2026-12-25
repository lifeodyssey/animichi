import type { Dict } from "../../../i18n/dictionaries";
import { Skeleton } from "../../../lib/Skeleton";
import { ROUTE_CARD_FRAME } from "./RouteStageCard";

/** How many cards the block stands in for. Two fills a phone screen's worth of
 * the list without claiming a length the read has not reported; a read that
 * lands three or none replaces this frame rather than trailing one. */
const PLACEHOLDER_CARDS = 2;

/** The shape of `RouteStageCard` in placeholders: the title and meta line of
 * `RouteSummary` over the step's pill, in the card's own frame. The frame stays
 * still: the pulse belongs to the `Skeleton` blocks inside it, and a frame that
 * pulsed too would stack a second opacity animation on their own.
 *
 * The blocks carry the real card's own measurements, because a frame that fills
 * with blocks of another size moves the list when the read lands. A bar of
 * `h-6` is the title's `text-base` line (16px × 1.5), a bar of `h-5` is the
 * meta's `text-sm` line (14px × 10/7), `gap-0.5` is the meta's own `mt-0.5`,
 * and the pill is the page's 44px button floor the step presses with. Those are the
 * boxes of a card whose title is one line, which is what a placeholder stands
 * in for, and they come to the same card height in either direction of the
 * frame (a desktop row and a phone column). */
function RouteCardPlaceholder() {
  return (
    <li aria-hidden="true" className={ROUTE_CARD_FRAME}>
      <RoutePlaceholderCopy />
      <Skeleton className="h-11 w-28 shrink-0 rounded-full" style={{ backgroundColor: "var(--v4-surface-subtle)" }} />
    </li>
  );
}

/** The copy above the step. `w-full` and not a content size: the frame aligns
 * its children to their own width, and a bar holding a percentage of a width
 * nothing has decided yet would be laid out at nothing. Its height stays the
 * two bars', which is the measurement this placeholder exists to match. */
function RoutePlaceholderCopy() {
  return (
    <div className="grid w-full min-w-0 gap-0.5">
      <Skeleton className="h-6 w-2/3 rounded-md" style={{ backgroundColor: "var(--v4-surface-subtle)" }} />
      <Skeleton className="h-5 w-1/3 rounded-md" style={{ backgroundColor: "var(--v4-surface-subtle)" }} />
    </div>
  );
}

/** 「マイ巡礼」 while its read is in flight: the title above stays (owner
 * 2026-12-02 #5), the cards' places fill with placeholders, and the one thing a
 * screen reader hears is the sentence this block has always announced — the
 * placeholders carry nothing of their own.
 *
 * No `aria-busy`: the block is unmounted the moment the read lands, so a busy
 * flag set here is never cleared by anyone — and a reader may hold the
 * announcement until it clears, which would swallow the sentence for good. */
export function RoutesLoading({ home }: { readonly home: Dict["home"] }) {
  return (
    <div role="status">
      <span className="sr-only">{home.my_routes_loading}</span>
      <ul aria-hidden="true" className="m-0 grid list-none gap-3 p-0">
        {Array.from({ length: PLACEHOLDER_CARDS }, (_unused, index) => <RouteCardPlaceholder key={index} />)}
      </ul>
    </div>
  );
}
