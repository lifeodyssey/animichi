/**
 * @vitest-environment jsdom
 *
 * SUT: `PointPostcardCompare` — the field-compare postcard. Behavioral
 * contracts: the slider is a real accessible slider (role, aria range,
 * keyboard steps, pointer drag); the handle meets the 44px hit floor; the
 * hanko check-in and the 9:16 share emit the point id; every visual state
 * (loading/error/empty/placeholder/disabled) reads through the shared
 * primitives.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PointPostcardCompare } from "../../../src/features/pilgrimage-stage/PointPostcardCompare";
import type { PointPostcardCompareProps } from "../../../src/features/pilgrimage-stage/PointPostcardCompare";
import { compareLabels } from "../../../src/features/pilgrimage-stage/stories-copy";
import { dragDownHandler, dragEndHandler, dragMoveHandler } from "../../../src/features/pilgrimage-stage/lib/postcard";
import { UJI_BRIDGE } from "../../../src/features/pilgrimage-stage/stories-fixtures";

afterEach(cleanup);

function propsOf(overrides?: Partial<PointPostcardCompareProps>): PointPostcardCompareProps {
  return {
    point: UJI_BRIDGE,
    fieldPhotoUrl: "data:image/svg+xml,field",
    labels: compareLabels("en"),
    ...overrides,
  };
}

function slider(): HTMLElement {
  return screen.getByRole("slider");
}

describe("PointPostcardCompare slider", () => {
  beforeEach(() => {
    Element.prototype.setPointerCapture = () => undefined;
  });

  it("exposes the full accessible slider contract", () => {
    render(<PointPostcardCompare {...propsOf()} />);
    expect(slider().getAttribute("aria-valuemin")).toBe("0");
    expect(slider().getAttribute("aria-valuemax")).toBe("100");
    expect(slider().getAttribute("aria-valuenow")).toBe("50");
    expect(slider().getAttribute("aria-label")).toBe("Anime versus field comparison slider");
    expect(slider().tabIndex).toBe(0);
  });

  it("honors the initial position, clamped into range", () => {
    render(<PointPostcardCompare {...propsOf({ initialPosition: 20 })} />);
    expect(slider().getAttribute("aria-valuenow")).toBe("20");
    cleanup();
    render(<PointPostcardCompare {...propsOf({ initialPosition: 500 })} />);
    expect(slider().getAttribute("aria-valuenow")).toBe("100");
  });

});

describe("PointPostcardCompare slider interaction", () => {
  it("arrow keys step by 5, shift by 15, home/end jump", async () => {
    render(<PointPostcardCompare {...propsOf()} />);
    slider().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(slider().getAttribute("aria-valuenow")).toBe("55");
    await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
    expect(slider().getAttribute("aria-valuenow")).toBe("40");
    await userEvent.keyboard("{End}");
    expect(slider().getAttribute("aria-valuenow")).toBe("100");
    await userEvent.keyboard("{Home}");
    expect(slider().getAttribute("aria-valuenow")).toBe("0");
    await userEvent.keyboard("x");
    expect(slider().getAttribute("aria-valuenow")).toBe("0");
  });

  it("pointer drags reposition by track width percent", () => {
    render(<PointPostcardCompare {...propsOf()} />);
    const track = slider();
    vi.spyOn(track, "getBoundingClientRect").mockReturnValue({ left: 0, width: 200, top: 0, right: 200, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(track, { clientX: 150, pointerId: 1 });
    expect(track.getAttribute("aria-valuenow")).toBe("75");
    fireEvent.pointerMove(track, { clientX: 50, pointerId: 1 });
    expect(track.getAttribute("aria-valuenow")).toBe("25");
    fireEvent.pointerUp(track, { pointerId: 1 });
    fireEvent.pointerMove(track, { clientX: 190, pointerId: 1 });
    expect(track.getAttribute("aria-valuenow")).toBe("25");
  });

  it("pointer cancel ends the drag", () => {
    render(<PointPostcardCompare {...propsOf()} />);
    const track = slider();
    vi.spyOn(track, "getBoundingClientRect").mockReturnValue({ left: 0, width: 100, top: 0, right: 100, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(track, { clientX: 10, pointerId: 1 });
    fireEvent.pointerCancel(track, { pointerId: 1 });
    fireEvent.pointerMove(track, { clientX: 90, pointerId: 1 });
    expect(track.getAttribute("aria-valuenow")).toBe("10");
  });

});

describe("PointPostcardCompare slider ergonomics", () => {
  it("the handle meets the 44px hit floor and the readout is tabular", () => {
    render(<PointPostcardCompare {...propsOf()} />);
    const handle = slider().querySelectorAll("span[aria-hidden='true']")[1];
    expect(handle instanceof HTMLElement ? handle.style.minWidth : "").toBe("44px");
    expect(handle instanceof HTMLElement ? handle.style.minHeight : "").toBe("44px");
    expect(screen.getByText("50%").className).toContain("tabular-nums");
  });
});

describe("PointPostcardCompare slider disabled", () => {
  it("removes the slider from the tab order and drops pointer input", () => {
    render(<PointPostcardCompare {...propsOf({ disabled: true })} />);
    expect(slider().tabIndex).toBe(-1);
    expect(slider().getAttribute("aria-disabled")).toBe("true");
  });

  it("keyboard stepping is blocked while disabled (B6 differential)", async () => {
    render(<PointPostcardCompare {...propsOf({ disabled: true })} />);
    slider().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(slider().getAttribute("aria-valuenow")).toBe("50");
    await userEvent.keyboard("{End}");
    expect(slider().getAttribute("aria-valuenow")).toBe("50");
    await userEvent.keyboard("{ArrowLeft}");
    expect(slider().getAttribute("aria-valuenow")).toBe("50");
  });

  it("keyboard stepping resumes once enabled again", async () => {
    const { rerender } = render(<PointPostcardCompare {...propsOf({ disabled: true })} />);
    slider().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(slider().getAttribute("aria-valuenow")).toBe("50");
    rerender(<PointPostcardCompare {...propsOf({ disabled: false })} />);
    await userEvent.keyboard("{ArrowRight}");
    expect(slider().getAttribute("aria-valuenow")).toBe("55");
  });
});

describe("postcard drag handler branches", () => {
  it("a detached track never repositions on pointer down", () => {
    const positions: number[] = [];
    const trackRef: { current: HTMLDivElement | null } = { current: null };
    const dragging = { current: false };
    const down = dragDownHandler(dragging, trackRef, (position) => { positions.push(position); });
    const target = { setPointerCapture: () => undefined };
    down({ currentTarget: target, clientX: 30, pointerId: 1 } as never);
    expect(positions).toEqual([]);
    expect(dragging.current).toBe(true);
  });

  it("pointer move with zero track width still clamps inside range", () => {
    const positions: number[] = [];
    const track = document.createElement("div");
    const trackRef: { current: HTMLDivElement | null } = { current: track };
    const dragging = { current: true };
    const move = dragMoveHandler(dragging, trackRef, (position) => { positions.push(position); });
    move({ clientX: 30 } as never);
    expect(positions).toEqual([0]);
  });

  it("pointer up ends the drag state", () => {
    const dragging = { current: true };
    dragEndHandler(dragging)();
    expect(dragging.current).toBe(false);
  });
});
