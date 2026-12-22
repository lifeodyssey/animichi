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
import { PointMapCanvas } from "../../../src/features/pilgrimage-stage/PointMapCanvas";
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

describe("PointMapCanvas list activation branches", () => {
  it("without a select handler rows are inert buttons", () => {
    render(<PointMapCanvas {...propsOf()} />);
    const row = screen.getAllByRole("button", { pressed: false })[0];
    if (row === undefined) throw new Error("expected a point row");
    expect(row.getAttribute("disabled")).not.toBeNull();
  });
});

describe("PointMapCanvas real session cluster shape (Thread 1 differential)", () => {
  it("single-point stops with empty memberPoints still render in the accessible list and never in the empty state", () => {
    render(<PointMapCanvas {...propsOf()} />);
    expect(screen.queryByText(/no points|nothing yet|empty/i)).toBeNull();
    const rows = screen.getAllByRole("button", { pressed: false });
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(screen.getByText("京阪宇治駅")).toBeTruthy();
  });

  it("the map input receives every anchor even when memberPoints is empty", async () => {
    const surface = fakeMapSurface();
    const syncSpy = vi.spyOn(surface, "syncPoints");
    render(<PointMapCanvas {...propsOf({ mapSurface: surface })} />);
    await waitFor(() => { expect(syncSpy).toHaveBeenCalled(); });
    const lastCall = syncSpy.mock.calls[syncSpy.mock.calls.length - 1];
    const syncedPoints = lastCall?.[0] as readonly { id: string }[];
    expect(syncedPoints.some((point) => point.id === "point-keihan-uji")).toBe(true);
    expect(syncedPoints.some((point) => point.id === "point-omi-jingu")).toBe(true);
  });
});

describe("PointMapCanvas error overlay reachability (Thread 2 differential)", () => {
  it("the retry button lifts above the absolute map layer and receives the click", async () => {
    const onRetry = vi.fn();
    render(<PointMapCanvas {...propsOf({ clusters: [], error: "upstream_unavailable", onRetry })} />);
    const retry = screen.getByRole("button", { name: "Try again" });
    const overlay = retry.closest("div.relative");
    expect(overlay?.className ?? "").toContain("z-10");
    await userEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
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

  it("empty renders the quiet attribution shell and no announcement card", () => {
    /* B4 (Pixel QA r1): the itinerary pane owns the "no points yet"
     * explanation; the map pane's copy of it was a red-lit duplicate. The
     * empty map now reads as a quiet canvas carrying only the attribution a
     * live basemap would paint. */
    render(<PointMapCanvas {...propsOf({ clusters: [] })} />);
    expect(screen.queryByText("No pilgrimage points yet")).toBeNull();
    expect(screen.getByText("© OpenStreetMap contributors, Protomaps")).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("a failed map surface with points shows the hint status", () => {
    render(<PointMapCanvas {...propsOf({ mapSurface: fakeMapSurface(), mapStatus: "failed" })} />);
    expect(screen.getByRole("status").textContent).toContain("signal");
  });
});
