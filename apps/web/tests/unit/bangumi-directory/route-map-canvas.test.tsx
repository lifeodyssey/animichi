/**
 * @vitest-environment jsdom
 *
 * SUT: `RouteMapCanvas` — the `/routes/$routeId` route overview map mount.
 * Behavior: mounts the single `MapSurfacePort` with the locale's MapLibre UI
 * strings, syncs the stops, fits their padded bounds, tears down on unmount,
 * and stays inert without WebGL or points.
 */

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouteMapCanvas } from "../../../src/features/bangumi-directory/RouteMapCanvas";
import type { MapSurfacePort } from "../../../src/platform/ports";
import type { Point } from "@animichi/contract";

const mock = vi.hoisted(() => {
  const surface = {
    mount: vi.fn<(container: HTMLElement) => Promise<void>>(() => Promise.resolve()),
    unmount: vi.fn<() => void>(),
    syncPoints: vi.fn<MapSurfacePort["syncPoints"]>(),
    fitBounds: vi.fn<MapSurfacePort["fitBounds"]>(),
    focus: vi.fn<MapSurfacePort["focus"]>(),
    status: vi.fn<MapSurfacePort["status"]>(() => "ready"),
  };
  return { surface, createAdapter: vi.fn<(options: unknown) => MapSurfacePort>(() => surface) };
});

vi.mock("../../../src/platform/map-surface/maplibre", () => ({ createMapLibreSurfaceAdapter: mock.createAdapter }));
vi.mock("../../../src/lib/map/map-style", () => ({ createMapStyleInput: (mode: string) => ({ mode }) }));

function pointOf(id: string, latitude: number, longitude: number): Point {
  return { id, name: id, bangumi_id: "bg", screenshot_url: "", latitude, longitude };
}

const POINTS = [pointOf("p1", 34.89, 135.8), pointOf("p2", 34.91, 135.84)];

beforeEach(() => {
  vi.stubGlobal("WebGL2RenderingContext", {});
  mock.createAdapter.mockClear();
  for (const fn of Object.values(mock.surface)) fn.mockClear();
  mock.surface.mount.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RouteMapCanvas mounting", () => {
  it("mounts with localized UI strings, syncs copies and fits the padded bounds", async () => {
    const view = render(<RouteMapCanvas points={POINTS} label="順路マップ" locale="ja" />);
    const host = screen.getByRole("img", { name: "順路マップ" });
    await waitFor(() => { expect(mock.surface.syncPoints).toHaveBeenCalledTimes(1); });
    expect(mock.createAdapter).toHaveBeenCalledWith({ style: { mode: "pmtiles" }, locale: { "Map.Title": "地図" } });
    expect(mock.surface.mount).toHaveBeenCalledWith(host);
    /* jsdom never resolves the oklch accent probe, so the fourth argument —
     * the dynamic route-line tint — stays undefined and the adapter keeps its
     * own fallback; the browser resolves it to sRGB. */
    expect(mock.surface.syncPoints).toHaveBeenCalledWith(POINTS, undefined, undefined, undefined);
    const bounds = mock.surface.fitBounds.mock.calls[0]?.[0];
    expect(bounds?.west).toBeCloseTo(135.82 - 0.04 * 0.53, 6);
    expect(bounds?.east).toBeCloseTo(135.82 + 0.04 * 0.53, 6);
    expect(bounds?.south).toBeCloseTo(34.9 - 0.02 * 0.53, 6);
    expect(bounds?.north).toBeCloseTo(34.9 + 0.02 * 0.53, 6);
    expect(bounds?.padding).toEqual({ top: 12, left: 12, right: 12, bottom: 38 });
    view.unmount();
    expect(mock.surface.unmount).toHaveBeenCalledTimes(1);
  });

  it("clamps the minimum bounds spread and uses desktop padding on a wide container", async () => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { value: 1200, configurable: true });
    try {
      render(<RouteMapCanvas points={[pointOf("p1", 34.9, 135.8), pointOf("p2", 34.9, 135.8)]} label="Route map" locale="en" />);
      await waitFor(() => { expect(mock.surface.fitBounds).toHaveBeenCalledTimes(1); });
      const bounds = mock.surface.fitBounds.mock.calls[0]?.[0];
      expect(mock.createAdapter).toHaveBeenCalledWith({ style: { mode: "pmtiles" }, locale: { "Map.Title": "Map" } });
      expect(bounds?.south).toBeCloseTo(34.9 - 0.0012, 6);
      expect(bounds?.north).toBeCloseTo(34.9 + 0.0012, 6);
      expect(bounds?.west).toBeCloseTo(135.8 - 0.0016, 6);
      expect(bounds?.east).toBeCloseTo(135.8 + 0.0016, 6);
      expect(bounds?.padding).toEqual({ top: 48, left: 48, right: 48, bottom: 40 });
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    }
  });
});

describe("RouteMapCanvas cleanup", () => {
  it("tears down when the component unmounts before the mount settles", async () => {
    let resolveMount: (() => void) | undefined;
    mock.surface.mount.mockReturnValueOnce(new Promise<void>((resolve) => { resolveMount = resolve; }));
    const view = render(<RouteMapCanvas points={POINTS} label="順路マップ" locale="zh" />);
    await waitFor(() => { expect(mock.surface.mount).toHaveBeenCalledTimes(1); });
    view.unmount();
    if (resolveMount === undefined) throw new Error("mount gate missing");
    resolveMount();
    await waitFor(() => { expect(mock.surface.unmount).toHaveBeenCalledTimes(1); });
    expect(mock.surface.syncPoints).not.toHaveBeenCalled();
    expect(mock.createAdapter).toHaveBeenCalledWith({ style: { mode: "pmtiles" }, locale: { "Map.Title": "地图" } });
  });

  it("contains a rejected mount without throwing or syncing", async () => {
    mock.surface.mount.mockRejectedValueOnce(new Error("webgl lost"));
    const view = render(<RouteMapCanvas points={POINTS} label="順路マップ" locale="ja" />);
    await waitFor(() => { expect(mock.surface.mount).toHaveBeenCalledTimes(1); });
    await act(async () => { await Promise.resolve(); });
    expect(mock.surface.syncPoints).not.toHaveBeenCalled();
    view.unmount();
    expect(mock.surface.unmount).not.toHaveBeenCalled();
  });
});

describe("RouteMapCanvas inert postures", () => {
  it("mounts nothing when there are no points", async () => {
    render(<RouteMapCanvas points={[]} label="順路マップ" locale="ja" />);
    await act(async () => { await Promise.resolve(); });
    expect(mock.createAdapter).not.toHaveBeenCalled();
  });

  it("mounts nothing without WebGL2", async () => {
    vi.unstubAllGlobals();
    render(<RouteMapCanvas points={POINTS} label="順路マップ" locale="ja" />);
    await act(async () => { await Promise.resolve(); });
    expect(mock.createAdapter).not.toHaveBeenCalled();
  });
});

/* The pin-spread probe is data-only instrumentation the capture harness reads
 * from the container's dataset. jsdom never installs requestAnimationFrame,
 * so these tests drive the frame queue by hand — each frame runs exactly the
 * callbacks the probe enqueued, nothing more. */
interface FrameHarness { runFrame(): void; count(): number }
function installFrameQueue(): FrameHarness {
  const queue: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { queue.push(callback); return queue.length; });
  return {
    runFrame(): void { for (const cb of queue.splice(0)) cb(performance.now()); },
    count(): number { return queue.length; },
  };
}

function fakePin(x: number, y: number, parent: HTMLElement): void {
  const pin = document.createElement("div");
  pin.dataset.mapPin = "";
  pin.getBoundingClientRect = () => ({ x, y, width: 24, height: 24, top: y, left: x, right: x + 24, bottom: y + 24, toJSON: () => ({}) });
  parent.appendChild(pin);
}

describe("RouteMapCanvas pin-spread probe", () => {
  it("writes the longest-axis pixel spread of the stop pins into the container dataset", async () => {
    const frames = installFrameQueue();
    const view = render(<RouteMapCanvas points={POINTS} label="順路マップ" locale="ja" />);
    const host = screen.getByRole("img", { name: "順路マップ" });
    await waitFor(() => { expect(mock.surface.syncPoints).toHaveBeenCalledTimes(1); });
    /* First probe frame: the map markers only exist once the engine applies
     * the pending sync, so no pins yet — the probe must re-measure instead of
     * writing nothing. */
    act(() => { frames.runFrame(); });
    expect(host.dataset.pinSpreadPx).toBeUndefined();
    fakePin(10, 100, host);
    fakePin(60, 330, host);
    act(() => { frames.runFrame(); });
    /* Vertical spread (230) beats horizontal (50): a north–south river walk
     * must not collapse into one illegible clump. */
    expect(host.dataset.pinSpreadPx).toBe("230");
    expect(frames.count()).toBe(0);
    view.unmount();
  });

  it("gives up after the frame cap instead of looping forever on a bare shell", async () => {
    const frames = installFrameQueue();
    render(<RouteMapCanvas points={POINTS} label="順路マップ" locale="ja" />);
    const host = screen.getByRole("img", { name: "順路マップ" });
    await waitFor(() => { expect(mock.surface.syncPoints).toHaveBeenCalledTimes(1); });
    for (let frame = 0; frame < 95; frame += 1) act(() => { frames.runFrame(); });
    expect(frames.count()).toBe(0);
    expect(host.dataset.pinSpreadPx).toBeUndefined();
  });
});
