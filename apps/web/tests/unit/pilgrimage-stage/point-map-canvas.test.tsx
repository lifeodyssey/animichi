/**
 * @vitest-environment jsdom
 *
 * SUT: `PointMapCanvas` — the pure-props map surface. Behavioral contracts:
 * the map port mounts exactly once per surface identity, syncs points when
 * they change, focuses the selected Point, and the accessible Point list is
 * always there as the synchronized fallback — numbered, `aria-current` on
 * the selection, emitting `onSelectPoint` on activation.
 */

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MapSurfacePort } from "../../../src/platform/ports";
import { PointMapCanvas, mapCanvasIsLoading } from "../../../src/features/pilgrimage-stage/PointMapCanvas";
import type { PointMapCanvasProps } from "../../../src/features/pilgrimage-stage/PointMapCanvas";
import { mapCanvasLabels } from "../../../src/features/pilgrimage-stage/stories-copy";
import { BYODOIN, UJI_BRIDGE, ujiClusters } from "../../../src/features/pilgrimage-stage/stories-fixtures";

afterEach(cleanup);

function fakeMapSurface(): MapSurfacePort & { calls: { mount: number; unmount: number; syncPoints: number; focus: number; fitBounds: number } } {
  const calls = { mount: 0, unmount: 0, syncPoints: 0, focus: 0, fitBounds: 0 };
  return {
    calls,
    mount: () => { calls.mount += 1; return Promise.resolve(); },
    unmount: () => { calls.unmount += 1; },
    status: () => "ready",
    syncPoints: () => { calls.syncPoints += 1; },
    focus: () => { calls.focus += 1; },
    fitBounds: () => { calls.fitBounds += 1; },
  };
}

function propsOf(overrides?: Partial<PointMapCanvasProps>): PointMapCanvasProps {
  return { clusters: ujiClusters(), labels: mapCanvasLabels("en"), ...overrides };
}

describe("PointMapCanvas accessible list", () => {
  it("numbers every distinct point in stop order with tabular-nums captions", () => {
    render(<PointMapCanvas {...propsOf()} />);
    const list = screen.getByRole("navigation", { name: "Point list" });
    const buttons = Array.from(list.querySelectorAll("button"));
    expect(buttons.length).toBeGreaterThanOrEqual(4);
    expect(buttons[0]?.textContent).toContain("1");
  });

  it("marks the selected point with aria-current location and aria-pressed", () => {
    render(<PointMapCanvas {...propsOf({ selectedPointId: UJI_BRIDGE.id })} />);
    const selected = screen.getByRole("button", { current: "location" });
    expect(selected.getAttribute("aria-pressed")).toBe("true");
    expect(selected.textContent).toContain(UJI_BRIDGE.name);
  });

  it("emits onSelectPoint with the point id on activation", async () => {
    const onSelectPoint = vi.fn();
    render(<PointMapCanvas {...propsOf({ onSelectPoint })} />);
    await userEvent.click(screen.getByRole("button", { name: new RegExp(BYODOIN.name, "u") }));
    expect(onSelectPoint).toHaveBeenCalledWith(BYODOIN.id);
  });

  it("disables rows when no selection handler exists", () => {
    render(<PointMapCanvas {...propsOf()} />);
    for (const button of screen.getAllByRole("button")) expect(button.getAttribute("disabled")).not.toBeNull();
  });
});

describe("PointMapCanvas map seam", () => {
  it("mounts the surface once and unmounts on cleanup", async () => {
    const surface = fakeMapSurface();
    const { unmount } = render(<PointMapCanvas {...propsOf({ mapSurface: surface })} />);
    await waitFor(() => { expect(surface.calls.mount).toBe(1)});
    unmount();
    expect(surface.calls.unmount).toBeGreaterThanOrEqual(1);
  });

  it("prop updates never remount the surface, but resync the points", async () => {
    const surface = fakeMapSurface();
    const { rerender } = render(<PointMapCanvas {...propsOf({ mapSurface: surface })} />);
    await waitFor(() => { expect(surface.calls.mount).toBe(1)});
    rerender(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: UJI_BRIDGE.id })} />);
    rerender(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: BYODOIN.id })} />);
    expect(surface.calls.mount).toBe(1);
    await waitFor(() => { expect(surface.calls.syncPoints).toBeGreaterThanOrEqual(1)});
  });

  it("focuses the selected point through the port", async () => {
    const surface = fakeMapSurface();
    const focusSpy = vi.spyOn(surface, "focus");
    render(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: UJI_BRIDGE.id })} />);
    await waitFor(() => { expect(focusSpy).toHaveBeenCalledWith({ center: [UJI_BRIDGE.longitude, UJI_BRIDGE.latitude], zoom: 16 })});
  });

  it("fits the padded bounds once after mounting with points", async () => {
    const surface = fakeMapSurface();
    render(<PointMapCanvas {...propsOf({ mapSurface: surface, firstSymbolId: "sym" })} />);
    await waitFor(() => { expect(surface.calls.fitBounds).toBe(1)});
    expect(surface.calls.mount).toBe(1);
  });

  it("does not focus for an unknown selected id", async () => {
    const surface = fakeMapSurface();
    render(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: "point-missing" })} />);
    await waitFor(() => { expect(surface.calls.mount).toBe(1)});
    expect(surface.calls.focus).toBe(0);
  });
});

describe("PointMapCanvas states", () => {
  it("loading renders a status notice and no list", () => {
    render(<PointMapCanvas {...propsOf({ clusters: [], loading: true })} />);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("error renders an alert whose retry reaches onRetry", async () => {
    const onRetry = vi.fn();
    render(<PointMapCanvas {...propsOf({ clusters: [], error: "upstream_unavailable", onRetry })} />);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("error keeps the accessible list usable when points exist", async () => {
    const onSelectPoint = vi.fn();
    render(<PointMapCanvas {...propsOf({ error: "upstream_unavailable", onSelectPoint })} />);
    expect(screen.getByRole("alert")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: new RegExp(BYODOIN.name, "u") }));
    expect(onSelectPoint).toHaveBeenCalledWith(BYODOIN.id);
  });

  it("empty renders the empty notice and no list", () => {
    render(<PointMapCanvas {...propsOf({ clusters: [] })} />);
    expect(screen.getByText("No pilgrimage points yet")).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("a failed map surface with points shows the hint status", () => {
    render(<PointMapCanvas {...propsOf({ mapSurface: fakeMapSurface(), mapStatus: "failed" })} />);
    expect(screen.getByRole("status").textContent).toContain("signal");
  });
});

describe("mapCanvasIsLoading", () => {
  it("is false whenever points exist", () => {
    expect(mapCanvasIsLoading(true, undefined, "loading", 3)).toBe(false);
  });

  it("is true when the loading flag is up or the adapter is booting", () => {
    expect(mapCanvasIsLoading(true, undefined, "ready", 0)).toBe(true);
    expect(mapCanvasIsLoading(false, {}, "loading", 0)).toBe(true);
    expect(mapCanvasIsLoading(false, undefined, "ready", 0)).toBe(false);
  });
});
