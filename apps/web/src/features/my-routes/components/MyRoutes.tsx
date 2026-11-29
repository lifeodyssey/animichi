import type { SavedRoute } from "@animichi/contract";
import type { Dict } from "../../../i18n/dictionaries";
import { useDict } from "../../../i18n/LocaleProvider";
import { useMyRoutes } from "../hooks";
import { RouteStageCard } from "./RouteStageCard";

/** The retry sits under the failure line and presses like a stage's own step. */
const RETRY = "mt-3 animal-btn animal-btn-primary animal-btn-middle";

function RoutesUnavailable({ home, retry }: { readonly home: Dict["home"]; readonly retry: () => void }) {
  return (
    <div className="rounded-2xl bg-card p-4" role="alert">
      <p className="m-0 text-fg">{home.my_routes_error}</p>
      <button className={RETRY} type="button" onClick={retry}>{home.my_routes_retry}</button>
    </div>
  );
}

function RouteList({ routes, home }: { readonly routes: readonly SavedRoute[]; readonly home: Dict["home"] }) {
  if (routes.length === 0) return <p className="m-0 text-muted-fg">{home.my_routes_empty}</p>;
  return (
    <section aria-labelledby="my-routes-title" className="grid gap-3">
      <h2 className="m-0 text-fg" id="my-routes-title">{home.my_routes_title}</h2>
      <ul className="m-0 grid list-none gap-3 p-0">{routes.map((route) => <RouteStageCard key={route.id} home={home} route={route} />)}</ul>
    </section>
  );
}

/** 「マイ巡礼」: the routes the caller saved, the stage each one reached, and the
 * step each stage offers. Rendered only on the signed-in home — the route decides
 * whether to mount it at all, so this block never runs for a visitor without one. */
export function MyRoutes() {
  const home = useDict().home;
  const { routes, isPending, failed, retry } = useMyRoutes();
  if (isPending) return <p className="m-0 text-muted-fg" role="status">{home.my_routes_loading}</p>;
  if (failed) return <RoutesUnavailable home={home} retry={retry} />;
  return <RouteList home={home} routes={routes} />;
}
