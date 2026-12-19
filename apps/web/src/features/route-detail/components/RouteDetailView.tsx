import "../../../styles/route-detail.css";
import type { ReactNode } from "react";
import type { Locale } from "../../../i18n/locales";
import { MainContent } from "../../../lib/MainContent";
import { routeDetailCopyFor } from "../lib/copy";
import type { RouteDetailCopy } from "../lib/copy";
import {
  ROUTE_DETAIL_SCHEMA_VERSION,
  deriveRouteDataState,
  isRouteEmpty,
} from "../lib/data-state";
import type { RouteDataState, RouteDetail } from "../lib/data-state";
import { GoldBar } from "./GoldBar";
import { Hero } from "./Hero";

/**
 * The route detail page (spec-route-detail §1): gold bar → hero → the plan. It
 * illuminates elements by data (gold bar today, 完走 badge when completed). The
 * plan itself, map and stops, is the chat route card's, which this feature may
 * not import: the route hands it in as `children`.
 */
interface RouteDetailViewProps {
  readonly detail: RouteDetail;
  readonly locale: Locale;
  readonly now: Date;
  /** The drawn plan; not shown for a route with no stop to draw. */
  readonly children: ReactNode;
}

interface RouteStateProps {
  readonly detail: RouteDetail;
  readonly state: RouteDataState;
  readonly copy: RouteDetailCopy;
}

function EmptySpots({ copy }: { readonly copy: RouteDetailCopy }) {
  return (
    <section className="route-card route-panel">
      <p className="route-panel__title">{copy.emptyTitle}</p>
      <p className="route-panel__body">{copy.emptyBody}</p>
    </section>
  );
}

function goldBarPayload(state: RouteDataState, detail: RouteDetail, copy: RouteDetailCopy) {
  if (state !== "today") return null;
  return { schema_version: ROUTE_DETAIL_SCHEMA_VERSION, label: copy.goldBar, href: `/walk/${detail.id}` };
}

function GoldBarSlot({ detail, state, copy }: RouteStateProps) {
  const payload = goldBarPayload(state, detail, copy);
  if (!payload) return null;
  return <GoldBar payload={payload} />;
}

export function RouteDetailView({ detail, locale, now, children }: RouteDetailViewProps) {
  const copy = routeDetailCopyFor(locale);
  const state = deriveRouteDataState(detail, now);
  return (<MainContent className="route-detail">
    <GoldBarSlot detail={detail} state={state} copy={copy} />
    <Hero detail={detail} state={state} copy={copy} />
    {isRouteEmpty(detail) ? <EmptySpots copy={copy} /> : <section className="route-card route-panel">{children}</section>}
  </MainContent>);
}
