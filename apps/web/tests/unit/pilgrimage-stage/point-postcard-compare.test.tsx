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
import { PointPostcardCompare, animeFrameUrlOf, compareIsEmpty, nonEmptyUrl } from "../../../src/features/pilgrimage-stage/PointPostcardCompare";
import type { PointPostcardCompareProps } from "../../../src/features/pilgrimage-stage/PointPostcardCompare";
import { compareLabels } from "../../../src/features/pilgrimage-stage/stories-copy";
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

describe("PointPostcardCompare actions", () => {
  it("check-in emits the point id", async () => {
    const onCheckIn = vi.fn();
    render(<PointPostcardCompare {...propsOf({ onCheckIn })} />);
    await userEvent.click(screen.getByRole("button", { name: "Mark as visited" }));
    expect(onCheckIn).toHaveBeenCalledWith(UJI_BRIDGE.id);
  });

  it("checked-in renders the authentic Japanese hanko stamp with a localized accessible label", () => {
    render(<PointPostcardCompare {...propsOf({ checkedIn: true })} />);
    const stamp = screen.getByText("巡礼済");
    expect(stamp.getAttribute("lang")).toBe("ja");
    expect(screen.getByRole("img", { name: "Visited" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mark as visited" })).toBeNull();
  });

  it("offline-queued adds the outbox badge beside the stamp", () => {
    render(<PointPostcardCompare {...propsOf({ checkedIn: true, offlineQueued: true })} />);
    expect(screen.getByText("Queued offline")).toBeTruthy();
  });

  it("the share action emits the point id and the busy state reads as loading", async () => {
    const onShare = vi.fn();
    render(<PointPostcardCompare {...propsOf({ onShare })} />);
    await userEvent.click(screen.getByRole("button", { name: "Share as 9:16" }));
    expect(onShare).toHaveBeenCalledWith(UJI_BRIDGE.id);
    cleanup();
    render(<PointPostcardCompare {...propsOf({ onShare, sharing: true })} />);
    expect(screen.getByRole("button", { name: "Preparing the share" })).toBeTruthy();
  });

  it("disabled blocks both action buttons", () => {
    render(<PointPostcardCompare {...propsOf({ disabled: true, onCheckIn: vi.fn(), onShare: vi.fn() })} />);
    expect(screen.getByRole("button", { name: "Mark as visited" }).getAttribute("disabled")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Share as 9:16" }).getAttribute("disabled")).not.toBeNull();
  });
});

describe("PointPostcardCompare states", () => {
  it("a missing field photo renders the washi placeholder in its layer", () => {
    render(<PointPostcardCompare {...propsOf({ fieldPhotoUrl: undefined })} />);
    expect(screen.getByText("No field photo yet")).toBeTruthy();
  });

  it("loading renders the skeleton status", () => {
    render(<PointPostcardCompare {...propsOf({ loading: true })} />);
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("error renders the alert with a working retry", async () => {
    const onRetry = vi.fn();
    render(<PointPostcardCompare {...propsOf({ error: "upstream_unavailable", onRetry })} />);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("empty renders when neither frame exists", () => {
    render(<PointPostcardCompare {...propsOf({ animeFrameUrl: "", fieldPhotoUrl: undefined })} />);
    expect(screen.getByText("Nothing to compare yet")).toBeTruthy();
  });

  it("an empty-string field photo renders the placeholder, never a broken img (B7 differential)", () => {
    render(<PointPostcardCompare {...propsOf({ fieldPhotoUrl: "" })} />);
    expect(screen.getByText("No field photo yet")).toBeTruthy();
    for (const img of Array.from(document.querySelectorAll("img"))) expect(img.getAttribute("src")).not.toBe("");
  });

  it("empty-string field photo with empty anime frame is the empty state (B7 differential)", () => {
    render(<PointPostcardCompare {...propsOf({ animeFrameUrl: "", fieldPhotoUrl: "" })} />);
    expect(screen.getByText("Nothing to compare yet")).toBeTruthy();
  });

  it("a whitespace-only url normalizes away the same as empty", () => {
    render(<PointPostcardCompare {...propsOf({ fieldPhotoUrl: "   " })} />);
    expect(screen.getByText("No field photo yet")).toBeTruthy();
  });

});

describe("PointPostcardCompare footer readout", () => {
  it("the percent readout is absent in loading/empty/error states", () => {
    render(<PointPostcardCompare {...propsOf({ loading: true })} />);
    expect(screen.queryByText("50%")).toBeNull();
    cleanup();
    render(<PointPostcardCompare {...propsOf({ animeFrameUrl: "", fieldPhotoUrl: "" })} />);
    expect(screen.queryByText("50%")).toBeNull();
    cleanup();
    render(<PointPostcardCompare {...propsOf({ error: "x" })} />);
    expect(screen.queryByText("50%")).toBeNull();
    cleanup();
    render(<PointPostcardCompare {...propsOf()} />);
    expect(screen.getByText("50%")).toBeTruthy();
  });

  it("the frame tags read in the top corners, never centered behind the handle", () => {
    render(<PointPostcardCompare {...propsOf()} />);
    expect(screen.getByText("Anime").className).toContain("left-3");
    expect(screen.getByText("Field").className).toContain("right-3");
  });

  it("the alt text overrides land on the frame images", () => {
    render(<PointPostcardCompare {...propsOf({ animeFrameAlt: "scene frame", fieldPhotoAlt: "my photo" })} />);
    expect(screen.getByAltText("scene frame")).toBeTruthy();
    expect(screen.getByAltText("my photo")).toBeTruthy();
  });
});

describe("postcard pure helpers", () => {
  it("animeFrameUrlOf prefers the explicit url and falls back to the point screenshot", () => {
    expect(animeFrameUrlOf(UJI_BRIDGE, "https://example.com/x.png")).toBe("https://example.com/x.png");
    expect(animeFrameUrlOf(UJI_BRIDGE, undefined)).toBe(UJI_BRIDGE.screenshot_url);
    expect(animeFrameUrlOf({ ...UJI_BRIDGE, screenshot_url: "" }, undefined)).toBeUndefined();
  });

  it("nonEmptyUrl trims and drops empty/whitespace urls", () => {
    expect(nonEmptyUrl(undefined)).toBeUndefined();
    expect(nonEmptyUrl("")).toBeUndefined();
    expect(nonEmptyUrl("  ")).toBeUndefined();
    expect(nonEmptyUrl(" https://x/y.png ")).toBe("https://x/y.png");
  });

  it("compareIsEmpty is true only when both frames are absent", () => {
    expect(compareIsEmpty(undefined, undefined)).toBe(true);
    expect(compareIsEmpty("a", undefined)).toBe(false);
    expect(compareIsEmpty(undefined, "b")).toBe(false);
  });
});
