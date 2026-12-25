/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHeadlessMapSurfaceAdapter } from "../../../src/platform/map-surface/headless";
import { createMapLibreSurfaceAdapter } from "../../../src/platform/map-surface/maplibre";
import { TEST_STYLE } from "./fixtures-style";
import { fakeMapState, resetFakeMaps, type FakeMapRecord } from "./_fake-maplibre";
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

});

const PAIR = [
  { id: "a", name: "A", bangumi_id: "b", screenshot_url: "", latitude: 35, longitude: 135 },
  { id: "b", name: "B", bangumi_id: "b", screenshot_url: "", latitude: 35.01, longitude: 135.01 },
];
const UJI_TEAL = "rgb(11, 95, 90)";

function lineColorOf(map: FakeMapRecord | undefined): unknown {
  const layer = map?.layers.get("itineraryLine");
  return layer?.paint?.["line-color"];
}

async function mountedReadyAdapter() {
  const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
  await adapter.mount(document.createElement("div"));
  await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
  return adapter;
}

describe("maplibre incremental sync", () => {
  it("updates the existing itinerary source and layer on a later sync", async () => {
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
    await adapter.mount(document.createElement("div"));
    await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
    const first = { id: "a", name: "A", bangumi_id: "b", screenshot_url: "", latitude: 35, longitude: 135 };
    const second = { ...first, id: "b", latitude: 35.01, longitude: 135.01 };
    adapter.syncPoints([first], "labels");
    const map = fakeMapState.instances[0];
    const original = map?.sources.get("itinerary")?.data;
    adapter.syncPoints([first, second], "labels");
    expect(map?.addedLayers).toHaveLength(1);
    expect(map?.sources.get("itinerary")?.data).not.toBe(original);
    expect(map?.sources.get("itinerary")?.data).toMatchObject({
      features: [{ geometry: { coordinates: [[135, 35], [135.01, 35.01]] } }],
    });
  });

  it("paints the leg line with the host-resolved route color on the first sync", async () => {
    const adapter = await mountedReadyAdapter();
    adapter.syncPoints(PAIR, "labels", undefined, UJI_TEAL);
    expect(lineColorOf(fakeMapState.instances[0])).toBe(UJI_TEAL);
  });

  it("keeps the inari red fallback and repaints in place when the accent arrives on a later sync", async () => {
    const adapter = await mountedReadyAdapter();
    adapter.syncPoints(PAIR, "labels");
    const map = fakeMapState.instances[0];
    expect(lineColorOf(map)).toBe("#BA2C25");
    adapter.syncPoints(PAIR, "labels", undefined, UJI_TEAL);
    expect(map?.addedLayers).toHaveLength(1);
    expect(map?.paintCalls).toEqual([{ layer: "itineraryLine", property: "line-color", value: UJI_TEAL }]);
  });

  it("carries the route color through a sync queued before the map loads", async () => {
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
    adapter.syncPoints(PAIR, "labels", undefined, UJI_TEAL);
    await adapter.mount(document.createElement("div"));
    await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
    expect(lineColorOf(fakeMapState.instances[0])).toBe(UJI_TEAL);
  });

});

describe("headless map surface inspection", () => {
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

interface FitOptions { readonly padding?: { readonly top: number; readonly left: number; readonly right: number; readonly bottom: number }; readonly maxZoom?: number }

function sizedContainer(width: number, height: number): HTMLDivElement {
  const container = document.createElement("div");
  Object.defineProperty(container, "clientWidth", { value: width, configurable: true });
  Object.defineProperty(container, "clientHeight", { value: height, configurable: true });
  return container;
}

function lastMap(): FakeMapRecord {
  const map = fakeMapState.instances.at(-1);
  if (map === undefined) throw new Error("no fake map instance");
  return map;
}

function fitOptionsOf(map: FakeMapRecord): FitOptions {
  return map.fitBoundsCalls[0]?.options as FitOptions;
}

async function readyAdapter(container: HTMLDivElement) {
  const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
  await adapter.mount(container);
  await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
  return adapter;
}

class FakeResizeObserver {
  static last: FakeResizeObserver | undefined;
  readonly callback: () => void;
  constructor(callback: ResizeObserverCallback) { this.callback = () => { callback([], this); }; FakeResizeObserver.last = this; }
  observe(): void { /* captured */ }
  unobserve(): void { /* no-op */ }
  disconnect(): void { /* no-op */ }
}

describe("maplibre map surface camera readiness differentials (V1)", () => {
  it("replays a fitBounds queued before load and clamps oversized padding inside the canvas budget", async () => {
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
    const mounting = adapter.mount(sizedContainer(572, 720));
    adapter.fitBounds({ west: 135.805, south: 34.889, east: 135.81, north: 34.894, padding: { top: 64, left: 28, right: 420, bottom: 334 } });
    await mounting;
    await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
    const map = lastMap();
    const options = fitOptionsOf(map);
    expect(map.resizeCalls).toBeGreaterThanOrEqual(1);
    expect(map.fitBoundsCalls).toHaveLength(1);
    expect(options.maxZoom).toBe(16);
    expect(options.padding).toEqual({ top: 64, left: 28, right: 194, bottom: 259 });
    expect((options.padding?.left ?? 0) + (options.padding?.right ?? 0)).toBeLessThanOrEqual(314);
    expect((options.padding?.top ?? 0) + (options.padding?.bottom ?? 0)).toBeLessThanOrEqual(396);
    adapter.unmount();
  });

  it("waits for a valid ResizeObserver sizing before fitting a zero-size container", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    try {
      const container = document.createElement("div");
      const adapter = await readyAdapter(container);
      adapter.fitBounds({ west: 135.8, south: 34.88, east: 135.81, north: 34.9, padding: { top: 40, left: 20, right: 200, bottom: 160 } });
      expect(lastMap().fitBoundsCalls).toHaveLength(0);
      Object.defineProperty(container, "clientWidth", { value: 200, configurable: true });
      Object.defineProperty(container, "clientHeight", { value: 120, configurable: true });
      FakeResizeObserver.last?.callback();
      const options = fitOptionsOf(lastMap());
      expect(lastMap().fitBoundsCalls).toHaveLength(1);
      expect((options.padding?.left ?? 0) + (options.padding?.right ?? 0)).toBeLessThanOrEqual(110);
      expect((options.padding?.top ?? 0) + (options.padding?.bottom ?? 0)).toBeLessThanOrEqual(66);
      adapter.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("highlights the first pin as active when no point is selected, and the selected pin once chosen", async () => {
    const adapter = await readyAdapter(document.createElement("div"));
    const first = { id: "a", name: "A", bangumi_id: "b", screenshot_url: "", latitude: 35, longitude: 135 };
    const second = { ...first, id: "b", name: "B", latitude: 35.01, longitude: 135.01 };
    adapter.syncPoints([first, second], "labels");
    expect([...document.querySelectorAll("[data-map-pin]")].map((marker) => marker.getAttribute("data-map-pin-active"))).toEqual(["true", "false"]);
    adapter.syncPoints([first, second], "labels", "b");
    expect([...document.querySelectorAll("[data-map-pin]")].map((marker) => marker.getAttribute("data-map-pin-active"))).toEqual(["false", "true"]);
    adapter.unmount();
  });
});
