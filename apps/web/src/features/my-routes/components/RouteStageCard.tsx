import type { SavedRoute } from "@animichi/contract";
import { Link } from "@tanstack/react-router";
import type { Dict } from "../../../i18n/dictionaries";
import { nextDestination, nextStepCopyKey, stageCopyKey } from "../lib/route-stage";

/** The library's own pill, so the stage's step presses like every other
 * control on the page. */
const CTA = "animal-btn animal-btn-primary animal-btn-middle no-underline";

function NextStepLink({ route, label }: { readonly route: SavedRoute; readonly label: string }) {
  if (nextDestination(route.status) === "chat") {
    return <Link className={CTA} to="/chat" search={{ route: route.id }}>{label}</Link>;
  }
  return <Link className={CTA} to="/routes/$routeId" params={{ routeId: route.id }}>{label}</Link>;
}

/** One saved route: what it is, how big it is, the stage it reached, and the
 * single next step that stage offers. */
export function RouteStageCard({ route, home }: { readonly route: SavedRoute; readonly home: Dict["home"] }) {
  const points = `${String(route.point_ids.length)} ${home.route_points}`;
  return (
    <li className="rounded-2xl bg-card p-4">
      <h3 className="m-0 text-fg">{route.title}</h3>
      <p className="mt-1 mb-3 text-sm text-muted-fg"><span>{points}</span> · <span>{home[stageCopyKey(route.status)]}</span></p>
      <NextStepLink route={route} label={home[nextStepCopyKey(route.status)]} />
    </li>
  );
}
