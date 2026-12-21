/**
 * @vitest-environment jsdom
 *
 * SUT: the `PointMapCanvas` mount contract differentials — firstSymbolId and
 * data updates never remount the surface, in-flight points sync after
 * resolution, focus replays in order, and stale StrictMode arms can never
 * tear down a live remount. Every test uses a deferred-resolution surface
 * so the asynchronous arms are controlled, never timing-dependent.
 */

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { MapSurfacePort } from "../../../src/platform/ports";
import { PointMapCanvas } from "../../../src/features/pilgrimage-stage/PointMapCanvas";
import type { PointMapCanvasProps } from "../../../src/features/pilgrimage-stage/PointMapCanvas";
import { mapCanvasLabels } from "../../../src/features/pilgrimage-stage/stories-copy";
import { UJI_BRIDGE, ujiClusters } from "../../../src/features/pilgrimage-stage/stories-fixtures";

afterEach(cleanup);

function propsOf(overrides?: Partial<PointMapCanvasProps>): PointMapCanvasProps {
  return { clusters: ujiClusters(), labels: mapCanvasLabels("en"), ...overrides };
}

function deferredMountSurface() {
  const calls = { mount: 0, unmount: 0, syncPoints: 0, focus: 0, fitBounds: 0 };
  const resolvers: (() => void)[] = [];
  const syncedPoints: (readonly unknown[])[] = [];
  const order: string[] = [];
  const surface: MapSurfacePort & { calls: typeof calls; resolvers: typeof resolvers; syncedPoints: typeof syncedPoints; order: typeof order } = {
    calls,
    resolvers,
    syncedPoints,
    order,
    mount: () => { calls.mount += 1; order.push("mount"); return new Promise((resolve) => { resolvers.push(() => { order.push("mount:resolved"); resolve(); }); }); },
    unmount: () => { calls.unmount += 1; order.push("unmount"); },
    status: () => "ready",
    syncPoints: (points) => { calls.syncPoints += 1; syncedPoints.push(points); order.push("sync"); },
    focus: () => { calls.focus += 1; order.push("focus"); },
    fitBounds: () => { calls.fitBounds += 1; order.push("fit"); },
  };
  return surface;
}

describe("PointMapCanvas mount contract differentials", () => {
  it("firstSymbolId updates never remount the surface (B1 differential)", async () => {
    const surface = deferredMountSurface();
    const { rerender } = render(<PointMapCanvas {...propsOf({ mapSurface: surface, firstSymbolId: "sym-a" })} />);
    await waitFor(() => { surface.resolvers[0]?.(); });
    await waitFor(() => { expect(surface.calls.syncPoints).toBeGreaterThanOrEqual(1); });
    rerender(<PointMapCanvas {...propsOf({ mapSurface: surface, firstSymbolId: "sym-b" })} />);
    await waitFor(() => { expect(surface.calls.mount).toBe(1); });
    expect(surface.calls.unmount).toBe(0);
  });

  it("points arriving while mount is in flight sync after resolution (B3 differential)", async () => {
    const surface = deferredMountSurface();
    const { rerender } = render(<PointMapCanvas {...propsOf({ mapSurface: surface, clusters: [] })} />);
    rerender(<PointMapCanvas {...propsOf({ mapSurface: surface })} />);
    surface.resolvers[0]?.();
    await waitFor(() => { expect(surface.syncedPoints[0]?.length).toBeGreaterThan(0); });
    expect(surface.calls.fitBounds).toBe(1);
  });

});

describe("PointMapCanvas sync contract differentials", () => {
  it("a point name change with same coordinates resyncs (B3 signature differential)", async () => {
    const surface = deferredMountSurface();
    const { rerender } = render(<PointMapCanvas {...propsOf({ mapSurface: surface })} />);
    surface.resolvers[0]?.();
    await waitFor(() => { expect(surface.calls.syncPoints).toBe(1); });
    const renamed = ujiClusters().map((cluster) => ({ ...cluster, memberPoints: cluster.memberPoints.map((point) => ({ ...point, name: `${point.name}改` })) }));
    rerender(<PointMapCanvas {...propsOf({ mapSurface: surface, clusters: renamed })} />);
    await waitFor(() => { expect(surface.calls.syncPoints).toBe(2); });
  });

});

describe("PointMapCanvas focus contract differentials", () => {
  it("focus is never sent before mount resolves and replays after it (B4 differential)", async () => {
    const surface = deferredMountSurface();
    render(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: UJI_BRIDGE.id })} />);
    await act(async () => { await Promise.resolve(); });
    expect(surface.order).not.toContain("focus");
    surface.resolvers[0]?.();
    await waitFor(() => { expect(surface.order).toContain("focus"); });
    expect(surface.order.indexOf("focus")).toBeGreaterThan(surface.order.indexOf("mount:resolved"));
    expect(surface.calls.fitBounds).toBe(0);
  });

});

describe("PointMapCanvas StrictMode differentials", () => {
  it("a stale StrictMode arm resolving late can never tear down the live remount (B2 differential)", async () => {
    const surface = deferredMountSurface();
    const { rerender, unmount } = render(<PointMapCanvas {...propsOf({ mapSurface: surface })} />);
    rerender(<PointMapCanvas {...propsOf({ mapSurface: undefined })} />);
    rerender(<PointMapCanvas {...propsOf({ mapSurface: surface })} />);
    expect(surface.calls.mount).toBe(2);
    surface.resolvers[0]?.();
    await act(async () => { await Promise.resolve(); });
    expect(surface.calls.unmount).toBe(0);
    expect(surface.order).not.toContain("unmount");
    surface.resolvers[1]?.();
    await waitFor(() => { expect(surface.calls.syncPoints).toBe(1); });
    unmount();
    expect(surface.calls.unmount).toBe(1);
  });

  it("cleanup of a resolved mount unmounts exactly once", async () => {
    const surface = deferredMountSurface();
    const { unmount } = render(<PointMapCanvas {...propsOf({ mapSurface: surface })} />);
    surface.resolvers[0]?.();
    await waitFor(() => { expect(surface.calls.syncPoints).toBe(1); });
    unmount();
    expect(surface.calls.unmount).toBe(1);
  });
});

describe("PointMapCanvas fit/focus resolution differentials (B3)", () => {
  it("an unknown stale selectedPointId at mount resolution still fits the bounds", async () => {
    const surface = deferredMountSurface();
    render(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: "point-stale" })} />);
    surface.resolvers[0]?.();
    await waitFor(() => { expect(surface.calls.fitBounds).toBe(1); });
    expect(surface.calls.focus).toBe(0);
  });

  it("a selection set at mount resolution with empty points focuses the moment matching points arrive", async () => {
    const surface = deferredMountSurface();
    const { rerender } = render(<PointMapCanvas {...propsOf({ mapSurface: surface, clusters: [], selectedPointId: UJI_BRIDGE.id })} />);
    surface.resolvers[0]?.();
    await waitFor(() => { expect(surface.calls.syncPoints).toBe(1); });
    expect(surface.calls.focus).toBe(0);
    rerender(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: UJI_BRIDGE.id })} />);
    await waitFor(() => { expect(surface.calls.focus).toBe(1); });
    expect(surface.order.indexOf("focus")).toBeGreaterThan(surface.order.lastIndexOf("sync"));
  });

  it("points churn resolving to the same selected point never refocuses redundantly", async () => {
    const surface = deferredMountSurface();
    const { rerender } = render(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: UJI_BRIDGE.id })} />);
    surface.resolvers[0]?.();
    await waitFor(() => { expect(surface.calls.focus).toBe(1); });
    const renamed = ujiClusters().map((cluster) => ({ ...cluster, memberPoints: cluster.memberPoints.map((point) => ({ ...point, name: `${point.name}改` })) }));
    rerender(<PointMapCanvas {...propsOf({ mapSurface: surface, clusters: renamed, selectedPointId: UJI_BRIDGE.id })} />);
    await waitFor(() => { expect(surface.calls.syncPoints).toBe(2); });
    expect(surface.calls.focus).toBe(1);
  });

  it("clearing the selection after an initial plotted selection hands positioning back to the bounds fit", async () => {
    const surface = deferredMountSurface();
    const { rerender } = render(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: UJI_BRIDGE.id })} />);
    surface.resolvers[0]?.();
    await waitFor(() => { expect(surface.calls.focus).toBe(1); });
    expect(surface.calls.fitBounds).toBe(0);
    rerender(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: undefined })} />);
    await waitFor(() => { expect(surface.calls.fitBounds).toBe(1); });
  });
});

describe("PointMapCanvas reselection differential (F1)", () => {
  it("selecting a point, clearing, then re-selecting the same point focuses twice", async () => {
    const surface = deferredMountSurface();
    const { rerender } = render(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: UJI_BRIDGE.id })} />);
    surface.resolvers[0]?.();
    await waitFor(() => { expect(surface.calls.focus).toBe(1); });
    rerender(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: undefined })} />);
    await waitFor(() => { expect(surface.calls.fitBounds).toBe(1); });
    rerender(<PointMapCanvas {...propsOf({ mapSurface: surface, selectedPointId: UJI_BRIDGE.id })} />);
    await waitFor(() => { expect(surface.calls.focus).toBe(2); });
  });
});
