import type { ChatDataPart, Itinerary, TimedItinerary } from "@animichi/contract";
import type { Locale } from "../../../i18n/locales";
import { chatDictFor } from "../i18n";
import type { IntentCardProps } from "./Cards";
import { RouteOverview, TrailMapGate } from "./RouteCard";
import type { AttachBasemap } from "./SearchMap";
import { ItineraryTimeline } from "./TimedItinerary";
import { routePresentation } from "./route-presentation";

type MapMount = Readonly<{ attach?: AttachBasemap }>;
type Props = MapMount & Readonly<{ itinerary: Itinerary; locale: Locale }>;

function walkMinutes({ legs }: TimedItinerary): number {
  return legs.reduce((total, leg) => (leg.mode === "walk" ? total + leg.duration_minutes : total), 0);
}

/** The plan as the answer the route card reads. Its stops are counted as they are
 * drawn: a saved place since taken down, or merged into its neighbour, is not one. */
function planPart(itinerary: Itinerary): ChatDataPart {
  const timed = itinerary.timed_itinerary;
  return { intent: "plan_route", data: { itinerary: { ...itinerary, point_count: timed.stops.length, total_walk_minutes: walkMinutes(timed) } } };
}

function PlanSections({ part, dict, attach }: IntentCardProps & MapMount) {
  const { view, scenes } = routePresentation(part);
  return (
    <div className="grid gap-5">
      <RouteOverview part={part} dict={dict} view={view} />
      <TrailMapGate part={part} dict={dict} attach={attach} showMapsLink />
      <ItineraryTimeline view={view} scenes={scenes} dict={dict} />
    </div>
  );
}

/** A saved route's plan, drawn with the chat route card's own parts. The page
 * around it has the title, and there is nothing left to save. */
export function SavedRoutePlan({ itinerary, locale, attach }: Props) {
  return <PlanSections part={planPart(itinerary)} dict={chatDictFor(locale)} attach={attach} />;
}
