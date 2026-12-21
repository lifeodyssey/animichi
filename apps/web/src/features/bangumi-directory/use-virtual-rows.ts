/**
 * React binding of the fixed-row windowing arithmetic: tracks the scroll
 * position of the directory's scroll container and derives the render window
 * through `virtualWindowFor`. The hook owns nothing else — no fetching, no
 * storage; it is the minimal state the DOM itself cannot express.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject, UIEvent } from "react";
import { POINT_LIST_VIRTUALIZATION_THRESHOLD } from "./lib/constants";
import { virtualWindowFor, type VirtualWindow } from "./lib/virtual-rows";

export interface VirtualRowsBinding {
  /** The resolved window over the full row list. */
  readonly window: VirtualWindow;
  /** Whether the list is long enough to virtualize at all. */
  readonly virtualized: boolean;
  /** Ref the scroll container must receive. */
  readonly containerRef: RefObject<HTMLDivElement | null>;
  /** Scroll handler for the container. */
  readonly onScroll: (event: UIEvent<HTMLDivElement>) => void;
}

interface ScrollMetrics {
  readonly topPx: number;
  readonly viewportHeightPx: number;
}

const INITIAL_METRICS: ScrollMetrics = { topPx: 0, viewportHeightPx: 0 };

function metricsOf(element: HTMLDivElement): ScrollMetrics {
  return { topPx: element.scrollTop, viewportHeightPx: element.clientHeight };
}

/** Track the directory list's scroll metrics. The ref callback measures the
 * viewport once on mount (clientHeight is stable for a fixed-height CSS
 * container); the scroll handler updates thereafter. State never copies the
 * row list — only the two numbers the window arithmetic needs. */
function useMeasuredViewport(containerRef: RefObject<HTMLDivElement | null>, rowCount: number, setMetrics: (metrics: ScrollMetrics) => void): void {
  /* Measure the viewport once mounted (and again when the row list changes
   * identity, which usually accompanies a container resize anyway): the
   * scroll handler alone would never learn the height before the first
   * scroll, so the window would open at overscan size only. */
  useEffect(() => {
    const element = containerRef.current;
    if (element !== null) setMetrics(metricsOf(element));
  }, [containerRef, rowCount, setMetrics]);
}

export function useVirtualRows(rowCount: number): VirtualRowsBinding {
  const [metrics, setMetrics] = useState<ScrollMetrics>(INITIAL_METRICS);
  const containerRef = useRef<HTMLDivElement | null>(null);
  useMeasuredViewport(containerRef, rowCount, setMetrics);
  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    setMetrics(metricsOf(event.currentTarget));
  }, []);
  const window = useMemo(() => virtualWindowFor(rowCount, metrics.topPx, metrics.viewportHeightPx), [rowCount, metrics]);
  return { window, virtualized: rowCount > POINT_LIST_VIRTUALIZATION_THRESHOLD, containerRef, onScroll };
}
