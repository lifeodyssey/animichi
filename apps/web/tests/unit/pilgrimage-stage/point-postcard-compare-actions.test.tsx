/**
 * @vitest-environment jsdom
 *
 * SUT: `PointPostcardCompare` — actions, states, footer readout, and the
 * pure compare helpers. Behavioral contracts: the hanko check-in and the
 * 9:16 share emit the point id; loading/error/empty states read through
 * the shared primitives; the percent readout exists only with the slider.
 */

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("PointPostcardCompare frame layering (Thread 3 differential)", () => {
  it("the anime frame carries the left-half clip-path while the field photo stays unclipped", () => {
    render(<PointPostcardCompare {...propsOf({ initialPosition: 50 })} />);
    const animeImg = screen.getByAltText(/anime reference frame/i);
    const fieldImg = screen.getByAltText(/field photo/i);
    expect(animeImg.style.clipPath).toBe("inset(0 50% 0 0)");
    expect(fieldImg.style.clipPath).toBe("");
  });

  it("the anime layer sits above the field layer in document order", () => {
    render(<PointPostcardCompare {...propsOf()} />);
    const animeImg = screen.getByAltText(/anime reference frame/i);
    const fieldImg = screen.getByAltText(/field photo/i);
    const order = animeImg.compareDocumentPosition(fieldImg);
    expect(order & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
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
