/**
 * @vitest-environment jsdom
 *
 * SUT: the Senbon Torii welcome timing contract — exact deterministic phase
 * transitions on a mocked clock (0ms gates, 540ms converged, 900ms done with
 * `onComplete` fired exactly once) and the reduced-motion instant settle.
 */

import { StrictMode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SenbonToriiWelcome } from "../../../src/components/field-walk/SenbonToriiWelcome";
import { welcomePhaseAt, prefersReducedMotionNow } from "../../../src/components/field-walk/lib/welcome-phase";
import { WELCOME_CONVERGENCE_MS, WELCOME_DURATION_MS } from "../../../src/components/field-walk/lib/constants";

afterEach(cleanup);

function phaseOf(container: HTMLElement): string | null {
  return container.querySelector("[data-welcome-phase]")?.getAttribute("data-welcome-phase") ?? null;
}

function fakeMediaList(query: string, matches: boolean): MediaQueryList {
  return Object.assign(new EventTarget(), { matches, media: query, onchange: null }) as MediaQueryList;
}

function mockReducedMotion(matches: boolean): void {
  window.matchMedia = (query: string) => fakeMediaList(query, matches);
}

describe("welcomePhaseAt pure contract", () => {
  it("maps the owner-locked timing budget exactly", () => {
    expect(WELCOME_CONVERGENCE_MS).toBe(540);
    expect(WELCOME_DURATION_MS).toBe(900);
    expect(welcomePhaseAt(0, false)).toBe("gates");
    expect(welcomePhaseAt(539, false)).toBe("gates");
    expect(welcomePhaseAt(540, false)).toBe("converged");
    expect(welcomePhaseAt(899, false)).toBe("converged");
    expect(welcomePhaseAt(900, false)).toBe("done");
    expect(welcomePhaseAt(0, true)).toBe("done");
  });
});

describe("SenbonToriiWelcome mocked-clock phases", () => {
  beforeEach(() => {
    mockReducedMotion(false);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts in the gates phase at 0ms", () => {
    const { container } = render(<SenbonToriiWelcome />);
    expect(phaseOf(container)).toBe("gates");
  });

  it("converges at 540ms exactly", () => {
    const { container } = render(<SenbonToriiWelcome />);
    act(() => { vi.advanceTimersByTime(539); });
    expect(phaseOf(container)).toBe("gates");
    act(() => { vi.advanceTimersByTime(1); });
    expect(phaseOf(container)).toBe("converged");
  });

  it("fires onComplete exactly once even across re-renders", () => {
    const onComplete = vi.fn();
    const { container, rerender } = render(<SenbonToriiWelcome onComplete={onComplete} />);
    act(() => { vi.advanceTimersByTime(900); });
    rerender(<SenbonToriiWelcome onComplete={onComplete} />);
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(phaseOf(container)).toBe("done");
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("settles done at 900ms with onComplete fired exactly once", () => {
    const onComplete = vi.fn();
    const { container } = render(<SenbonToriiWelcome onComplete={onComplete} />);
    act(() => { vi.advanceTimersByTime(899); });
    expect(phaseOf(container)).toBe("converged");
    expect(onComplete).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(phaseOf(container)).toBe("done");
    expect(onComplete).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

});

describe("SenbonToriiWelcome exactly-once discipline", () => {
  beforeEach(() => {
    mockReducedMotion(false);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("never restarts timers when the parent passes a fresh inline callback", () => {
    /* B3 differential: a changing callback identity must NOT re-run the
     * effect — the phase still converges on the ORIGINAL clock and
     * completion fires once, using the latest closure. */
    const calls: string[] = [];
    const { container, rerender } = render(<SenbonToriiWelcome onComplete={() => { calls.push("first"); }} />);
    act(() => { vi.advanceTimersByTime(300); });
    rerender(<SenbonToriiWelcome onComplete={() => { calls.push("second"); }} />);
    act(() => { vi.advanceTimersByTime(240); });
    expect(phaseOf(container)).toBe("converged");
    act(() => { vi.advanceTimersByTime(360); });
    expect(phaseOf(container)).toBe("done");
    expect(calls).toEqual(["second"]);
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(calls).toEqual(["second"]);
  });

  it("pinned phases never run timers nor fire completion", () => {
    const onComplete = vi.fn();
    const { container } = render(<SenbonToriiWelcome pinnedPhase="converged" onComplete={onComplete} />);
    expect(phaseOf(container)).toBe("converged");
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(phaseOf(container)).toBe("converged");
    expect(onComplete).not.toHaveBeenCalled();
  });
});

describe("SenbonToriiWelcome rendering contracts", () => {
  beforeEach(() => {
    mockReducedMotion(false);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("carries a host className onto the frame root", () => {
    const { container } = render(<SenbonToriiWelcome pinnedPhase="converged" className="host-extra" />);
    expect(container.querySelector(".host-extra")).not.toBeNull();
  });

  it("renders the wordmark, latin brand, title and tagline", () => {
    const { container } = render(<SenbonToriiWelcome />);
    expect(container.textContent).toContain("あにみち");
    expect(container.textContent).toContain("Animichi");
    expect(container.textContent).toContain("聖地巡礼");
    expect(container.textContent).toContain("あの画面に、行こう。");
  });

  it("marks fixed Japanese proper nouns with lang=ja", () => {
    const { container } = render(<SenbonToriiWelcome />);
    const wordmark = container.querySelector("span[lang='ja']");
    expect(wordmark?.textContent).toBe("あにみち");
  });

  it("renders the zero-network inline torii vector", () => {
    const { container } = render(<SenbonToriiWelcome />);
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg?.querySelectorAll("rect").length).toBeGreaterThan(10);
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("SenbonToriiWelcome reduced motion", () => {
  beforeEach(() => {
    mockReducedMotion(true);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires onComplete exactly once under StrictMode reduced motion", () => {
    const onComplete = vi.fn();
    render(<StrictMode><SenbonToriiWelcome onComplete={onComplete} /></StrictMode>);
    expect(onComplete).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("settles instantly at 0ms and fires onComplete once without any clock", () => {
    const onComplete = vi.fn();
    const { container } = render(<SenbonToriiWelcome onComplete={onComplete} />);
    expect(phaseOf(container)).toBe("done");
    expect(onComplete).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("prefersReducedMotionNow answers false when matchMedia is absent", () => {
    const original = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: undefined });
    expect(prefersReducedMotionNow()).toBe(false);
    Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: original });
  });
});
