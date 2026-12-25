import type { SavedRoute, SavedRouteStatus } from "@animichi/contract";
import { Link } from "@tanstack/react-router";
import type { Dict } from "../../../i18n/dictionaries";
import { useLocale } from "../../../i18n/LocaleProvider";
import { nextDestination, nextStepCopyKey, stageCopyKey } from "../lib/route-stage";

/* Flat v4 secondary pill: a quiet paper outline — the page's one vermilion
 * accent stays on the search submit, so the route steps never stack into a
 * wall of red buttons. */
const CTA = "ui-tap v4-focus-ring inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-full border border-hairline bg-surface px-5 text-body font-medium text-ink no-underline transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none hover:bg-surface-subtle active:bg-surface-subtle";

/** `ml-auto shrink-0` rides here because this span is the flex item. */
const CTA_GROUND = "ml-auto shrink-0";

/** The three stages in the semantic tints the surfaces already carry: a draft is
 * inari paper, ready to go is the interaction teal, a walked route is green. */
const STAGE_TINT = {
  draft: "bg-inari-soft text-inari",
  saved: "bg-surface-subtle text-ink-secondary",
  completed: "bg-surface-subtle text-ink",
} as const satisfies Record<SavedRouteStatus, string>;

const TAG = "rounded-full px-2 py-0.5 text-xs font-bold";

/** A phone stacks the summary over its step; a desktop reads them left to
 * right. Both directions are arbitrary properties: the library's own
 * `.flex-col`/`.flex-row` land in our utilities layer and beat a variant, so a
 * plain utility may never be paired with a breakpoint of the same property.
 *
 * Exported because the read-in-flight placeholder is this card's silhouette:
 * both draw the same frame, so the list does not reflow when the read lands. */
export const ROUTE_CARD_FRAME = "flex gap-3 rounded-2xl bg-surface px-4 py-3 [flex-direction:column] [align-items:flex-start] sm:[flex-direction:row] sm:[align-items:center]";

function StageTag({ status, home }: { readonly status: SavedRouteStatus; readonly home: Dict["home"] }) {
  return <span className={`${TAG} ${STAGE_TINT[status]}`}>{home[stageCopyKey(status)]}</span>;
}

/** How big the route is and the stage it reached: the tag replaces the bare
 * dot-separated word that used to sit beside the count. */
function RouteMeta({ route, home }: { readonly route: SavedRoute; readonly home: Dict["home"] }) {
  const points = `${String(route.point_ids.length)} ${home.route_points}`;
  return (
    <p className="mt-0.5 mb-0 flex flex-wrap items-center gap-1.5 text-caption text-ink-secondary">
      <span>{points}</span>
      <StageTag home={home} status={route.status} />
    </p>
  );
}

function RouteSummary({ route, home }: { readonly route: SavedRoute; readonly home: Dict["home"] }) {
  return (
    <div className="min-w-0">
      <h3 className="m-0 text-body font-bold text-ink">{route.title}</h3>
      <RouteMeta home={home} route={route} />
    </div>
  );
}

/** The detail loader reads its language from `search.hl` alone, so the step
 * carries the page's own language across; a draft's chat keeps its own.
 */
function NextStepLink({ route, label }: { readonly route: SavedRoute; readonly label: string }) {
  const locale = useLocale();
  if (nextDestination(route.status) === "chat") {
    return <Link className={CTA} to="/chat" search={{ route: route.id }}>{label}</Link>;
  }
  return <Link className={CTA} search={{ hl: locale }} to="/routes/$routeId" params={{ routeId: route.id }}>{label}</Link>;
}

/** One saved route: what it is, how big it is, the stage it reached, and the
 * single next step that stage offers. */
export function RouteStageCard({ route, home }: { readonly route: SavedRoute; readonly home: Dict["home"] }) {
  return (
    <li className={ROUTE_CARD_FRAME}>
      <RouteSummary home={home} route={route} />
      <span className={CTA_GROUND}><NextStepLink route={route} label={home[nextStepCopyKey(route.status)]} /></span>
    </li>
  );
}
