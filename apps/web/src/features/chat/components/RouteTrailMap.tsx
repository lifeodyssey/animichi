import type { LocatedSpot } from "../lib/spot-clusters";
import type { PointPlacement } from "../../bubble-map/bubble-geometry";
import { attachBasemap } from "../../bubble-map/bubble-map-controller";
import { useMemo } from "react";
import type { ReactNode } from "react";
import type { ChatDict } from "../i18n";
import { MapFallback } from "./ErrorStates/MapFallback";
import { percentStyle, useBasemap } from "./SearchMap";
import type { AttachBasemap, Basemap } from "./SearchMap";

type TrailProps = Readonly<{
  /** Route spots in walking order — pin numbers follow this order. */
  stations: readonly LocatedSpot[];
  /** Located result spots that did not make the route; rendered dimmed. */
  dimmed: readonly LocatedSpot[];
  dict: ChatDict;
  attach?: AttachBasemap;
  showBadge?: boolean;
  /** False when the surrounding card keeps its own Google Maps exit. */
  showMapsLink?: boolean;
}>;

type SpotsProps = Readonly<{ stations: readonly LocatedSpot[]; dimmed: readonly LocatedSpot[] }>;

interface TrailPlacements {
  readonly route: readonly PointPlacement[];
  readonly rest: readonly PointPlacement[];
}

function isInPicture({ leftPct, topPct }: PointPlacement): boolean {
  return leftPct >= 0 && leftPct <= 100 && topPct >= 0 && topPct <= 100;
}

/** MapLibre projects route and off-route spots through the same camera, which
 * looks at the route: an off-route spot may be nowhere in the picture. */
function trailPlacements(placements: readonly PointPlacement[], routeCount: number): TrailPlacements {
  return { route: placements.slice(0, routeCount), rest: placements.slice(routeCount).filter(isInPicture) };
}

function trackPoints(placements: readonly PointPlacement[]): string {
  return placements.map((placement) => `${String(placement.leftPct)},${String(placement.topPct)}`).join(" ");
}

function TrackLine({ placements }: Readonly<{ placements: readonly PointPlacement[] }>) {
  return (
    <svg className="chat-route-map__track" viewBox="0 0 100 100" preserveAspectRatio="none">
      <polyline className="chat-route-map__line" points={trackPoints(placements)} />
    </svg>
  );
}

type PinsProps = Readonly<{ placements: readonly PointPlacement[] }>;

// Position-keyed (like ClusterBubble): the whole overlay recomputes from the
// coordinate array, so index identity is stable within a placement set.
function DimmedPins({ placements }: PinsProps) {
  return placements.map((placement, index) => (
    <span key={index} className="chat-map-pin chat-map-pin--dimmed" style={percentStyle(placement)} />
  ));
}

function OrderedPins({ placements }: PinsProps) {
  return placements.map((placement, index) => (
    <span key={index} className="chat-route-pin" style={percentStyle(placement)}>
      {index + 1}
    </span>
  ));
}

/** Decorative overlay; the timeline list is the accessible walking order. */
function TrailOverlay({ placements, routeCount }: Readonly<{ placements: readonly PointPlacement[]; routeCount: number }>) {
  const { route, rest } = trailPlacements(placements, routeCount);
  return (
    <div className="chat-search-map__overlay" aria-hidden="true">
      <TrackLine placements={route} />
      <DimmedPins placements={rest} />
      <OrderedPins placements={route} />
    </div>
  );
}

function allCoords({ stations, dimmed }: SpotsProps) {
  return [...stations, ...dimmed].map((spot) => spot.coord);
}

function TrailFallback({ stations, dict, showMapsLink }: Readonly<{ stations: readonly LocatedSpot[]; dict: ChatDict; showMapsLink: boolean }>) {
  const first = stations[0];
  return <MapFallback dict={dict} lat={first?.coord.lat} lng={first?.coord.lng} showMapsLink={showMapsLink} />;
}

/** The camera is asked once for as long as the trail is the same: a new request is a new map. */
function useTrailBasemap({ stations, dimmed, dict, attach }: SpotsProps & Readonly<{ dict: ChatDict; attach: AttachBasemap }>): Basemap {
  const subjects = stations.length, creditsLabel = dict.route.mapCredits;
  const closeReading = useMemo(() => ({ subjects, creditsLabel }), [subjects, creditsLabel]);
  return useBasemap(allCoords({ stations, dimmed }), attach, closeReading);
}

type FrameProps = Readonly<{ basemap: Basemap; label: string; children: ReactNode }>;

/** What is drawn on the map is one image to a screen reader. The basemap is that
 * image's neighbour, not part of it: its credits button has to be reachable. */
function TrailFrame({ basemap, label, children }: FrameProps) {
  return (
    <div className="chat-search-map" aria-busy={basemap.status === "loading"}>
      <div ref={basemap.ref} className="chat-search-map__gl absolute! inset-0!" />
      <div className="pointer-events-none absolute inset-0" role="img" aria-label={label}>{children}</div>
    </div>
  );
}

/**
 * S1.5 map promotion: after route generation the map looks closely at the route,
 * draws the gold track, renumbers pins in walking order, dims off-route spots, and
 * shows the gold route pill. Tile failure degrades to D7 like every other basemap
 * surface.
 */
export function RouteTrailMap({ stations, dimmed, dict, attach = attachBasemap, showBadge = true, showMapsLink = true }: TrailProps) {
  const basemap = useTrailBasemap({ stations, dimmed, dict, attach });
  if (basemap.status === "fallback") return <TrailFallback stations={stations} dict={dict} showMapsLink={showMapsLink} />;
  return (
    <TrailFrame basemap={basemap} label={dict.route.mapLabel}>
      <TrailOverlay placements={basemap.placements} routeCount={stations.length} />
      {showBadge ? <span className="chat-route-pill">{dict.route.routePill}</span> : null}
    </TrailFrame>
  );
}
