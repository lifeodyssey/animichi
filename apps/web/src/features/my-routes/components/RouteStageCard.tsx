import type { SavedRoute, SavedRouteStatus } from "@animichi/contract";
import { Link } from "@tanstack/react-router";
import type { Dict } from "../../../i18n/dictionaries";
import { useLocale } from "../../../i18n/LocaleProvider";
import { nextDestination, nextStepCopyKey, stageCopyKey } from "../lib/route-stage";

/* The page's pill in local classes over the `--color-*` ramp (the retired
 * package's class layer is gone): same press shadow, same 44px floor. */
const CTA = "inline-flex min-h-[44px] items-center justify-center rounded-full border-2 border-primary bg-primary px-5 py-2 text-base font-bold text-primary-ink no-underline shadow-[var(--shadow-press)] transition-transform duration-100 [line-height:1.35] hover:-translate-y-0.5 active:translate-y-1 active:shadow-none motion-reduce:transition-none motion-reduce:transform-none";

/** `ml-auto shrink-0` rides here because this span is the flex item. */
const CTA_GROUND = "ml-auto shrink-0";

/** The three stages in the semantic tints the surfaces already carry: a draft is
 * inari paper, ready to go is the interaction teal, a walked route is green. */
const STAGE_TINT = {
  draft: "bg-inari-soft text-inari",
  saved: "bg-primary-soft text-primary-strong",
  completed: "bg-walk-bg text-walk-fg",
} as const satisfies Record<SavedRouteStatus, string>;

const TAG = "rounded-full px-2 py-0.5 text-xs font-bold";

/** A phone stacks the summary over its step; a desktop reads them left to
 * right. Both directions are arbitrary properties: the library's own
 * `.flex-col`/`.flex-row` land in our utilities layer and beat a variant, so a
 * plain utility may never be paired with a breakpoint of the same property.
 *
 * Exported because the read-in-flight placeholder is this card's silhouette:
 * both draw the same frame, so the list does not reflow when the read lands. */
export const ROUTE_CARD_FRAME = "flex gap-3 rounded-2xl bg-card px-4 py-3 [flex-direction:column] [align-items:flex-start] sm:[flex-direction:row] sm:[align-items:center]";

function StageTag({ status, home }: { readonly status: SavedRouteStatus; readonly home: Dict["home"] }) {
  return <span className={`${TAG} ${STAGE_TINT[status]}`}>{home[stageCopyKey(status)]}</span>;
}

/** How big the route is and the stage it reached: the tag replaces the bare
 * dot-separated word that used to sit beside the count. */
function RouteMeta({ route, home }: { readonly route: SavedRoute; readonly home: Dict["home"] }) {
  const points = `${String(route.point_ids.length)} ${home.route_points}`;
  return (
    <p className="mt-0.5 mb-0 flex flex-wrap items-center gap-1.5 text-sm text-muted-fg">
      <span>{points}</span>
      <StageTag home={home} status={route.status} />
    </p>
  );
}

function RouteSummary({ route, home }: { readonly route: SavedRoute; readonly home: Dict["home"] }) {
  return (
    <div className="min-w-0">
      <h3 className="m-0 text-base font-bold text-fg">{route.title}</h3>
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
