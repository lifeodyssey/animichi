/**
 * @vitest-environment jsdom
 *
 * SUT: `SchematicCartography` — the aspect-measuring schematic map. The
 * ResizeObserver measurement path is the contract: fallback viewBox before
 * measurement, measured aspect updates the viewBox width and pin scale,
 * degenerate entries (zero, negative, NaN, Infinity, missing) are ignored,
 * and unmount disconnects the observer.
 */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SchematicCartography } from "../../../src/components/ui/SchematicCartography";
import type { SchematicMapMarker } from "../../../src/components/ui/SchematicCartography";

const MARKERS: readonly SchematicMapMarker[] = [
  { x: 0.4, y: 0.4, label: "1–2" },
  { x: 0.6, y: 0.3, label: "3" },
];

interface ObserverHarness {
  readonly instances: FakeObserver[];
  restore(): void;
}

class FakeObserver {
  static readonly created: FakeObserver[] = [];
  readonly callbacks: ResizeObserverCallback;
  disconnected = false;
  constructor(callback: ResizeObserverCallback) {
    this.callbacks = callback;
    FakeObserver.created.push(this);
  }
  observe(): void { /* recording only */ }
  unobserve(): void { /* recording only */ }
  disconnect(): void { this.disconnected = true; }
  fire(width: number, height: number): void {
    const rect = { width, height } as DOMRectReadOnly;
    const entry: ResizeObserverEntry = { contentRect: rect, borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [], target: document.body };
    this.fireEntries([entry]);
  }
  fireEntries(entries: ResizeObserverEntry[]): void {
    this.callbacks(entries, this);
  }
}

function installFakeObserver(): ObserverHarness {
  FakeObserver.created.length = 0;
  vi.stubGlobal("ResizeObserver", FakeObserver);
  return { instances: FakeObserver.created, restore: () => { vi.unstubAllGlobals(); } };
}

function svgOf(container: HTMLElement): SVGSVGElement {
  const svg = container.querySelector("svg[data-schematic-map]");
  if (!(svg instanceof SVGSVGElement)) throw new Error("cartography svg missing");
  return svg;
}

function viewBoxOf(container: HTMLElement): string {
  return svgOf(container).getAttribute("viewBox") ?? "";
}

function renderAndMeasure(width: number, height: number): { container: HTMLElement; observer: FakeObserver } {
  const harness = installFakeObserver();
  const { container } = render(<SchematicCartography markers={MARKERS} />);
  const observer = harness.instances[0];
  if (observer === undefined) throw new Error("observer never constructed");
  act(() => { observer.fire(width, height); });
  return { container, observer };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SchematicCartography measurement", () => {
  it("renders the SSR-safe fallback viewBox before any measurement", () => {
    installFakeObserver();
    const { container } = render(<SchematicCartography markers={MARKERS} />);
    expect(viewBoxOf(container)).toBe("0 0 1000 600");
  });

  it("updates the viewBox width to the measured aspect and scales pins to the pane height", () => {
    const { container } = renderAndMeasure(686, 148);
    // 686/148 × 600 ≈ 2781 units wide; pins scale by 600/148 ≈ 4.05 units per css px.
    expect(viewBoxOf(container)).toBe(`0 0 ${String(Math.round((686 / 148) * 600))} 600`);
    const circle = container.querySelector("[data-schematic-pin='3'] circle");
    if (circle === null) throw new Error("single pin circle missing");
    expect(Number(circle.getAttribute("r"))).toBeCloseTo(12 * (600 / 148), 1);
  });

  it("ignores zero, negative, NaN and infinite pane dimensions", () => {
    const { container, observer } = renderAndMeasure(686, 148);
    const measured = viewBoxOf(container);
    for (const [w, h] of [[0, 148], [686, 0], [-10, 148], [686, -5], [NaN, 148], [686, Infinity]] as const) {
      act(() => { observer.fire(w, h); });
      expect(viewBoxOf(container)).toBe(measured);
    }
  });

  it("ignores an empty entry list without corrupting the viewBox", () => {
    const { container, observer } = renderAndMeasure(686, 148);
    const measured = viewBoxOf(container);
    act(() => { observer.fireEntries([]); });
    expect(viewBoxOf(container)).toBe(measured);
  });

  it("disconnects the observer on unmount", () => {
    installFakeObserver();
    const view = render(<SchematicCartography markers={MARKERS} />);
    const observer = FakeObserver.created[0];
    if (observer === undefined) throw new Error("observer never constructed");
    expect(observer.disconnected).toBe(false);
    view.unmount();
    expect(observer.disconnected).toBe(true);
  });

  it("keeps the fallback viewBox when ResizeObserver is unavailable", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const { container } = render(<SchematicCartography markers={MARKERS} />);
    expect(viewBoxOf(container)).toBe("0 0 1000 600");
  });
});

describe("SchematicCartography pins", () => {
  it("renders merged stop-run badges as pills wide enough for their label", () => {
    const { container } = renderAndMeasure(686, 148);
    const pill = container.querySelector("[data-schematic-pin='1–2'] rect");
    if (pill === null) throw new Error("merged pin pill missing");
    const unit = 600 / 148;
    const expected = 3 * 9.75 * 0.6 * unit + 2 * 8 * unit;
    expect(Number(pill.getAttribute("width"))).toBeCloseTo(expected, 1);
    expect(container.querySelector("[data-schematic-pin='1–2'] circle")).toBeNull();
  });

  it("highlights only the active pin with the accent fill", () => {
    installFakeObserver();
    const { container } = render(<SchematicCartography markers={MARKERS} activeIndex={0} />);
    const accentPins = [...container.querySelectorAll("[data-schematic-pin] circle, [data-schematic-pin] rect")]
      .filter((el) => el.getAttribute("fill") === "var(--color-accent)");
    expect(accentPins.length).toBe(1);
  });
});
