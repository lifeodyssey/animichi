import { describe, expect, it } from "vitest";
import { closeUp, overview } from "../../../src/features/bubble-map/basemap-camera";

const BRIDGE = { lat: 34.8931, lng: 135.8069 };
const SHRINE = { lat: 34.8921, lng: 135.8113 };

/** SUT: where a basemap looks. */
describe("closeUp", () => {
  it("shows every point, whatever order they come in", () => {
    const corners = [[135.8069, 34.8921], [135.8113, 34.8931]];
    expect(closeUp([BRIDGE, SHRINE]).bounds).toEqual(corners);
    expect(closeUp([SHRINE, BRIDGE]).bounds).toEqual(corners);
  });

  it("comes near enough to tell neighbouring stops apart", () => {
    expect(closeUp([BRIDGE, SHRINE]).fit.maxZoom).toBe(16);
  });

  it.each([["one place", [BRIDGE]], ["places on one spot", [BRIDGE, BRIDGE]]])("keeps the neighbourhood in view around %s", (_case, points) => {
    expect(closeUp(points).fit.maxZoom).toBe(15);
  });

  it("stays close on places in line with each other", () => {
    expect(closeUp([BRIDGE, { ...BRIDGE, lng: SHRINE.lng }]).fit.maxZoom).toBe(16);
    expect(closeUp([BRIDGE, { ...BRIDGE, lat: SHRINE.lat }]).fit.maxZoom).toBe(16);
  });
});

describe("overview", () => {
  it("shows the points from a distance", () => {
    expect(overview([BRIDGE, SHRINE])).toEqual({ bounds: [[135.8069, 34.8921], [135.8113, 34.8931]], fit: { padding: 64, maxZoom: 12, animate: false } });
  });
});
