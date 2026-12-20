/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHeadlessMapSurfaceAdapter } from "../../../src/platform/map-surface/headless";
import { createMapLibreSurfaceAdapter } from "../../../src/platform/map-surface/maplibre";
import { TEST_STYLE } from "./fixtures-style";
import { fakeMapState, resetFakeMaps } from "./_fake-maplibre";
import { defineMapSurfaceContract } from "./map-surface-contract";

vi.mock("maplibre-gl", async () => (await import("./_fake-maplibre")).maplibreModule);

beforeEach(resetFakeMaps);

defineMapSurfaceContract("headless map surface", () => createHeadlessMapSurfaceAdapter());
defineMapSurfaceContract("maplibre map surface", () => createMapLibreSurfaceAdapter({ style: TEST_STYLE }));

describe("maplibre map surface adapter details", () => {
  it("inserts itineraryLine before firstSymbolId and applies a pending sync after load", async () => {
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
    const container = document.createElement("div");
    await adapter.mount(container);
    adapter.syncPoints([{ id: "a", name: "A", bangumi_id: "b", screenshot_url: "", latitude: 35, longitude: 135 }], "labels");
    await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
    const map = fakeMapState.instances[0];
    expect(map?.addedLayers).toEqual([{ id: "itineraryLine", beforeId: "labels" }]);
    expect(map?.sources.get("itinerary")?.type).toBe("geojson");
    adapter.unmount();
    expect(map?.removed).toBe(1);
  });

  it("marks failed when the map emits an error", async () => {
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
    await adapter.mount(document.createElement("div"));
    await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
    fakeMapState.instances[0]?.emit("error");
    expect(adapter.status()).toBe("failed");
  });

  it("applies a sync queued before mount load fires", async () => {
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
    const point = { id: "a", name: "A", bangumi_id: "b", screenshot_url: "", latitude: 35, longitude: 135 };
    adapter.syncPoints([point], "labels");
    await adapter.mount(document.createElement("div"));
    await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
    expect(fakeMapState.instances[0]?.addedLayers).toEqual([{ id: "itineraryLine", beforeId: "labels" }]);
  });

  it("marks failed and rethrows when the map constructor fails", async () => {
    fakeMapState.throwOnConstruct = true;
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
    await expect(adapter.mount(document.createElement("div"))).rejects.toThrow("webgl unavailable");
    expect(adapter.status()).toBe("failed");
  });

  it("headless inspection records the last synchronized points and camera targets", async () => {
    const adapter = createHeadlessMapSurfaceAdapter();
    await adapter.mount(document.createElement("div"));
    const point = { id: "a", name: "A", bangumi_id: "bg", screenshot_url: "", latitude: 35, longitude: 135 };
    adapter.syncPoints([point], "labels");
    adapter.focus({ center: [135, 35], zoom: 10 });
    adapter.fitBounds({ west: 135, south: 35, east: 136, north: 36 });
    expect(adapter.points()).toEqual([point]);
    expect(adapter.firstSymbolId()).toBe("labels");
    expect(adapter.focusTarget()).toEqual({ center: [135, 35], zoom: 10 });
    expect(adapter.boundsTarget()).toEqual({ west: 135, south: 35, east: 136, north: 36 });
  });
});
