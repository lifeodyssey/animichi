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
    expect(mock.surface.syncPoints).toHaveBeenCalledWith(POINTS, undefined);
    const bounds = mock.surface.fitBounds.mock.calls[0]?.[0];
    expect(bounds?.west).toBeCloseTo(135.82 - 0.04 * 0.53, 6);
    expect(bounds?.east).toBeCloseTo(135.82 + 0.04 * 0.53, 6);
    expect(bounds?.south).toBeCloseTo(34.9 - 0.02 * 0.53, 6);
    expect(bounds?.north).toBeCloseTo(34.9 + 0.02 * 0.53, 6);
    expect(bounds?.padding).toEqual({ top: 10, left: 10, right: 10, bottom: 10 });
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
      expect(bounds?.padding).toEqual({ top: 48, left: 28, right: 420, bottom: 28 });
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
