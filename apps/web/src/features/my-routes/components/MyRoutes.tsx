import type { SavedRoute } from "@animichi/contract";
import type { ReactNode } from "react";
import type { Dict } from "../../../i18n/dictionaries";
import { useDict } from "../../../i18n/LocaleProvider";
import { useMyRoutes, type MyRoutesState } from "../hooks";
import { NewPilgrimageEntry } from "./NewPilgrimageEntry";
import { RoutesLoading } from "./RoutesLoading";
import { RouteStageCard } from "./RouteStageCard";

/** The library's own pill, so the retry presses like the stage step it repeats. */
const RETRY = "animal-btn animal-btn-primary animal-btn-middle";

/** Retry is teal, the page's interaction colour: pressing it is a stage's own
 * step, not the gold call to action. Only the two custom properties change. */
const RETRY_ROW = "mt-3 block [--animal-bg-color:var(--color-primary)] [--animal-text-color:var(--color-primary-ink)]";

function RoutesHeading({ home }: { readonly home: Dict["home"] }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="m-0 text-lg font-extrabold text-fg" id="my-routes-title">{home.my_routes_title}</h2>
      <NewPilgrimageEntry />
    </div>
  );
}

/** One frame for all four read states: the title and the entry into a fresh
 * chat do not blink in and out with the read. */
function MyRoutesSection({ home, children }: { readonly home: Dict["home"]; readonly children: ReactNode }) {
  return (
    <section aria-labelledby="my-routes-title" className="home-card">
      <RoutesHeading home={home} />
      {children}
    </section>
  );
}

function RoutesUnavailable({ home, retry }: { readonly home: Dict["home"]; readonly retry: () => void }) {
  return (
    <div className="rounded-2xl border-2 border-error-fg/30 bg-error-bg p-4" role="alert">
      <p className="m-0 font-bold text-error-strong">{home.my_routes_error}</p>
      <span className={RETRY_ROW}><button className={`${RETRY} min-h-[44px]`} type="button" onClick={retry}>{home.my_routes_retry}</button></span>
    </div>
  );
}

/** The fox's picture is cut along its right and bottom, so it sits in the card's
 * corner, and the card's rounding trims it. */
function RoutesEmpty({ home }: { readonly home: Dict["home"] }) {
  return (
    <div className="home-paper flex items-center gap-3 overflow-hidden pl-4">
      <p className="m-0 flex-1 py-4 text-fg">{home.my_routes_empty}</p>
      <img alt="" className="mt-2 h-20 w-auto shrink-0 self-end" height={149} src="/images/mascot/fox-peek-192.webp" width={153} />
    </div>
  );
}

function RouteList({ routes, home }: { readonly routes: readonly SavedRoute[]; readonly home: Dict["home"] }) {
  return (
    <ul className="m-0 grid list-none gap-3 p-0">
      {routes.map((route) => <RouteStageCard key={route.id} home={home} route={route} />)}
    </ul>
  );
}

function RoutesBody({ home, state }: { readonly home: Dict["home"]; readonly state: MyRoutesState }) {
  if (state.isPending) return <RoutesLoading home={home} />;
  if (state.failed) return <RoutesUnavailable home={home} retry={state.retry} />;
  if (state.routes.length === 0) return <RoutesEmpty home={home} />;
  return <RouteList home={home} routes={state.routes} />;
}

/** 「マイ巡礼」: the routes the caller saved, the stage each one reached, and the
 * step each stage offers. Rendered only on the signed-in home — the route decides
 * whether to mount it at all, so this block never runs for a visitor without one. */
export function MyRoutes() {
  const home = useDict().home;
  const state = useMyRoutes();
  return <MyRoutesSection home={home}><RoutesBody home={home} state={state} /></MyRoutesSection>;
}
