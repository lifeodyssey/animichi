/**
 * @vitest-environment jsdom
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MountBasemapOptions } from "../../../src/features/bubble-map/bubble-map-controller";
import { RouteTrailMap } from "../../../src/features/chat/components/RouteTrailMap";
import { ClusterBubbleMap, StaticSpotMap } from "../../../src/features/chat/components/SearchMap";
import { chatDictFor } from "../../../src/features/chat/i18n";
import type { LocatedSpot } from "../../../src/features/chat/lib/spot-clusters";

/** SUT: what a route's map asks of the basemap, and draws from its answer. */
afterEach(cleanup);

const dict = chatDictFor("ja");
const spot = (id: string, lat: number, lng: number): LocatedSpot => ({ id, name: id, coord: { lat, lng } });
const STATIONS = [spot("a", 34.893, 135.807), spot("b", 34.892, 135.811)];
const LEFT_OUT = [spot("x", 34.891, 135.809), spot("y", 34.839, 134.694)];

function basemap() {
  const requests: MountBasemapOptions[] = [];
  const attach = vi.fn((options: MountBasemapOptions) => { requests.push(options); return () => undefined; });
  return { attach, requests };
}

describe("the basemap a route asks for", () => {
  it("looks closely at the stops alone, and names its credits in the page's language", () => {
    const { attach, requests } = basemap();
    render(<RouteTrailMap stations={STATIONS} dimmed={LEFT_OUT} dict={chatDictFor("zh")} attach={attach} />);
    expect(requests.map(({ points, closeReading, creditsLabel }) => [points.length, closeReading, creditsLabel])).toEqual([[4, { subjects: 2 }, "地图来源"]]);
  });

  it("is kept while the answer streams in around it", () => {
    const { attach } = basemap();
    const view = render(<RouteTrailMap stations={STATIONS} dimmed={LEFT_OUT} dict={dict} attach={attach} />);
    view.rerender(<RouteTrailMap stations={STATIONS.map((stop) => ({ ...stop }))} dimmed={[...LEFT_OUT]} dict={dict} attach={attach} />);
    expect(attach).toHaveBeenCalledOnce();
  });

  it("is not what the search maps ask for, while still naming their credits", () => {
    const { attach, requests } = basemap();
    render(<StaticSpotMap spots={STATIONS} dict={dict} attach={attach} maxPins={50} />);
    render(<ClusterBubbleMap clusters={[{ spots: STATIONS, center: { lat: 34.8925, lng: 135.809 } }]} dict={dict} attach={attach} onSelect={vi.fn()} refocusIndex={null} />);
    expect(requests.map(({ closeReading, creditsLabel }) => [closeReading, creditsLabel])).toEqual([
      [undefined, dict.route.mapCredits],
      [undefined, dict.route.mapCredits],
    ]);
  });
});

describe("the places the plan left out", () => {
  it.each([
    ["in the picture", { leftPct: 60, topPct: 40 }, 1],
    ["past its left edge", { leftPct: -1, topPct: 40 }, 0],
    ["past its right edge", { leftPct: 101, topPct: 40 }, 0],
    ["above it", { leftPct: 60, topPct: -1 }, 0],
    ["below it", { leftPct: 60, topPct: 101 }, 0],
  ])("draws one that is %s as it should", (_where, placement, drawn) => {
    const { attach, requests } = basemap();
    render(<RouteTrailMap stations={STATIONS} dimmed={LEFT_OUT.slice(0, 1)} dict={dict} attach={attach} />);
    act(() => { requests[0]?.onProject?.([{ leftPct: 10, topPct: 20 }, { leftPct: 90, topPct: 80 }, placement]); });
    expect(document.querySelectorAll(".chat-map-pin--dimmed")).toHaveLength(drawn);
    expect([...document.querySelectorAll(".chat-route-pin")].map((pin) => pin.textContent)).toEqual(["1", "2"]);
  });
});

describe("the map to a screen reader", () => {
  it("is an image of the trail, with the basemap's credits outside it and not hidden", () => {
    render(<RouteTrailMap stations={STATIONS} dimmed={[]} dict={dict} attach={basemap().attach} />);
    const gl = document.querySelector(".chat-search-map__gl");
    expect(gl?.closest("[aria-hidden=true], [role=img]")).toBeNull();
    expect(screen.getByRole("img", { name: dict.route.mapLabel }).contains(gl)).toBe(false);
  });
});
