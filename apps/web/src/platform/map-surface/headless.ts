/**
 * Headless MapSurfacePort adapter: the accessible-list fallback used by
 * Storybook, Vitest and non-graphical shells. It remembers the immutable
 * targets and never needs a DOM or WebGL.
 */

import type { Point } from "@animichi/contract";
import type {
  MapBoundsTarget,
  MapFocusTarget,
  MapSurfacePort,
  MapSurfaceStatus,
} from "../ports";

/** The headless adapter plus inspection hooks for tests and stories. */
export interface HeadlessMapSurfaceAdapter extends MapSurfacePort {
  points(): readonly Point[];
  firstSymbolId(): string | undefined;
  focusTarget(): MapFocusTarget | undefined;
  boundsTarget(): MapBoundsTarget | undefined;
}

/** Create one headless map surface. */
export function createHeadlessMapSurfaceAdapter(): HeadlessMapSurfaceAdapter {
  return new HeadlessMapSurface();
}

class HeadlessMapSurface implements HeadlessMapSurfaceAdapter {
  private currentStatus: MapSurfaceStatus = "loading";
  private currentPoints: readonly Point[] = [];
  private currentFirstSymbolId: string | undefined;
  private currentFocus: MapFocusTarget | undefined;
  private currentBounds: MapBoundsTarget | undefined;

  mount(_container: HTMLElement): Promise<void> {
    this.currentStatus = "ready";
    return Promise.resolve();
  }

  unmount(): void {
    this.currentStatus = "loading";
    this.currentPoints = [];
    this.currentFirstSymbolId = undefined;
  }

  status(): MapSurfaceStatus {
    return this.currentStatus;
  }

  syncPoints(points: readonly Point[], firstSymbolId: string | undefined): void {
    this.currentPoints = points.map((point) => ({ ...point }));
    this.currentFirstSymbolId = firstSymbolId;
  }

  focus(target: MapFocusTarget): void {
    this.currentFocus = { center: [target.center[0], target.center[1]], zoom: target.zoom };
  }

  fitBounds(bounds: MapBoundsTarget): void {
    this.currentBounds = { ...bounds };
  }

  points(): readonly Point[] {
    return this.currentPoints;
  }

  firstSymbolId(): string | undefined {
    return this.currentFirstSymbolId;
  }

  focusTarget(): MapFocusTarget | undefined {
    return this.currentFocus;
  }

  boundsTarget(): MapBoundsTarget | undefined {
    return this.currentBounds;
  }
}
