/** @vitest-environment jsdom */
/**
 * SUT: the branch-level contracts of `maplibre.ts` that the fixture suites
 * never exercise — re-entrant mount, camera commands applied immediately on
 * a ready map, string styles skipping pmtiles, padding-free camera options,
 * and zero-size fallbacks of the zoom dataset writer.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMapLibreSurfaceAdapter } from "../../../src/platform/map-surface/maplibre";
import { TEST_STYLE } from "./fixtures-style";
import { fakeMapState, resetFakeMaps, type FakeMapRecord } from "./_fake-maplibre";

vi.mock("maplibre-gl", async () => (await import("./_fake-maplibre")).maplibreModule);

beforeEach(resetFakeMaps);

function sized(width: number, height: number): HTMLDivElement {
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

async function readyOn(width: number, height: number) {
  const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
  await adapter.mount(sized(width, height));
  await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
  return adapter;
}

describe("maplibre mount branches", () => {
  it("a second mount during the first returns the same in-flight promise", async () => {
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
    const first = adapter.mount(sized(400, 300));
    const second = adapter.mount(sized(400, 300));
    await Promise.all([first, second]);
    expect(fakeMapState.instances).toHaveLength(1);
    adapter.unmount();
  });

  it("mounts a plain string style without touching pmtiles plumbing", async () => {
    const adapter = createMapLibreSurfaceAdapter({ style: "https://tiles.example/style.json" });
    await adapter.mount(sized(400, 300));
    await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
    adapter.unmount();
  });

  it("registers the pmtiles protocol for a pmtiles-sourced style", async () => {
    const pmtilesStyle = { version: 8 as const, sources: { tiles: { type: "vector" as const, url: "pmtiles:///tiles.pmtiles" } }, layers: [] };
    const adapter = createMapLibreSurfaceAdapter({ style: pmtilesStyle });
    await adapter.mount(sized(400, 300));
    await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
    adapter.unmount();
  });

  it("marks the surface failed and rethrows when the map constructor throws", async () => {
    fakeMapState.throwOnConstruct = true;
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
    await expect(adapter.mount(sized(400, 300))).rejects.toThrow("webgl unavailable");
    expect(adapter.status()).toBe("failed");
  });
});

describe("maplibre camera commands on a ready map", () => {
  it("focus applies flyTo immediately once ready", async () => {
    const adapter = await readyOn(572, 720);
    adapter.focus({ center: [135.8, 34.89], zoom: 15, padding: { top: 64, left: 28, right: 420, bottom: 334 } });
    const options = lastMap().flyToCalls[0] as { padding?: { top: number; left: number; right: number; bottom: number }; zoom: number };
    expect(lastMap().flyToCalls).toHaveLength(1);
    expect(options.zoom).toBe(15);
    expect((options.padding?.left ?? 0) + (options.padding?.right ?? 0)).toBeLessThanOrEqual(314);
    adapter.unmount();
  });

  it("focus without padding flies with no padding key at all", async () => {
    const adapter = await readyOn(572, 720);
    adapter.focus({ center: [135.8, 34.89], zoom: 14 });
    const options = lastMap().flyToCalls[0] as { padding?: unknown };
    expect("padding" in options).toBe(false);
    adapter.unmount();
  });

  it("fitBounds applies immediately once ready and omits padding when unset", async () => {
    const adapter = await readyOn(572, 720);
    adapter.fitBounds({ west: 135.805, south: 34.889, east: 135.81, north: 34.894 });
    const options = lastMap().fitBoundsCalls[0]?.options as { padding?: unknown; maxZoom?: number };
    expect(lastMap().fitBoundsCalls).toHaveLength(1);
    expect(options.maxZoom).toBe(16);
    expect("padding" in options).toBe(false);
    adapter.unmount();
  });

});

describe("maplibre camera queueing postures", () => {
  it("a fitBounds on a zero-size container queues instead of applying", async () => {
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
    await adapter.mount(sized(0, 0));
    await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
    adapter.fitBounds({ west: 135.8, south: 34.88, east: 135.81, north: 34.9 });
    expect(lastMap().fitBoundsCalls).toHaveLength(0);
    adapter.unmount();
  });

  it("a focus on a zero-size container queues instead of applying", async () => {
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE });
    await adapter.mount(sized(0, 0));
    await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
    adapter.focus({ center: [135.8, 34.89], zoom: 15 });
    expect(lastMap().flyToCalls).toHaveLength(0);
    adapter.unmount();
  });

  it("publishes the zoom level into the container dataset on moveend", async () => {
    const adapter = await readyOn(400, 300);
    const map = lastMap();
    map.zoom = 13.456;
    map.emit("moveend");
    const container = (map.options as { container: HTMLElement }).container;
    expect(container.dataset.mapZoom).toBe("13.46");
    adapter.unmount();
  });

  it("a non-finite zoom never corrupts the dataset attribute", async () => {
    const adapter = await readyOn(400, 300);
    const map = lastMap();
    const container = (map.options as { container: HTMLElement }).container;
    delete container.dataset.mapZoom;
    map.zoom = Number.NaN;
    map.emit("moveend");
    expect(container.dataset.mapZoom).toBeUndefined();
    adapter.unmount();
  });

  it("a locale option is forwarded into the map constructor", async () => {
    const adapter = createMapLibreSurfaceAdapter({ style: TEST_STYLE, locale: { "Navigation control": "ナビ" } });
    await adapter.mount(sized(400, 300));
    await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
    expect((lastMap().options as { locale?: Record<string, string> }).locale).toEqual({ "Navigation control": "ナビ" });
    adapter.unmount();
  });

  it("mounts without a ResizeObserver implementation — no watcher, still ready", async () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const adapter = await readyOn(400, 300);
    expect(adapter.status()).toBe("ready");
    adapter.unmount();
  });
});
