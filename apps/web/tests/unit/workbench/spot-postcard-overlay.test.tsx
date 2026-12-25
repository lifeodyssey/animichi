/**
 * @vitest-environment jsdom
 *
 * SUT: `SpotPostcardOverlay` — the Act 2 floating gallery postcard. Behavior:
 * single reference still vs split anime/field curtain vs empty-photo
 * placeholder, the accessible slider's keyboard/pointer contract, the visited
 * hanko stamp and the close callback.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpotPostcardOverlay } from "../../../src/components/workbench/SpotPostcardOverlay";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import { UJI_BRIDGE } from "../../../src/features/pilgrimage-stage/stories-fixtures";

const copy = workbenchCopyFor("en");

beforeEach(() => {
  Element.prototype.setPointerCapture = () => undefined;
});
afterEach(cleanup);

function rectOf(width: number): DOMRect {
  return { left: 0, top: 0, width, height: 180, right: width, bottom: 180, x: 0, y: 0, toJSON: () => ({}) };
}

describe("SpotPostcardOverlay photo modes", () => {
  it("renders the single reference still with its episode tag and close callback", () => {
    const onClose = vi.fn();
    render(<SpotPostcardOverlay point={UJI_BRIDGE} copy={copy} onClose={onClose} />);
    expect(screen.getByRole("img", { name: UJI_BRIDGE.name }).getAttribute("src")).toBe(UJI_BRIDGE.screenshot_url);
    expect(screen.getByText("Anime frame · Ep. 5")).toBeTruthy();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.queryByText(copy.hankoVisited)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: copy.closePostcardLabel }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("falls back to the named placeholder when the point has no screenshot", () => {
    const empty = { ...UJI_BRIDGE, screenshot_url: "   " };
    render(<SpotPostcardOverlay point={empty} copy={copy} onClose={() => undefined} />);
    expect(screen.getAllByText(empty.name).length).toBeGreaterThan(0);
    expect(screen.queryByRole("img", { name: empty.name })).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("stamps the visited hanko and omits the episode suffix when the point has no episode", () => {
    const noEpisode = { ...UJI_BRIDGE, episode: undefined };
    render(<SpotPostcardOverlay point={noEpisode} checkedIn copy={copy} onClose={() => undefined} />);
    expect(screen.getByText("Anime frame")).toBeTruthy();
    expect(screen.getByText(copy.hankoVisited)).toBeTruthy();
  });
});

describe("SpotPostcardOverlay split curtain", () => {
  it("shows both photos behind an accessible slider with arrow-key steps", async () => {
    render(<SpotPostcardOverlay point={UJI_BRIDGE} fieldPhotoUrl="https://example.test/field.jpg" copy={copy} onClose={() => undefined} />);
    const slider = screen.getByRole("slider", { name: copy.postcardAriaLabel });
    expect(slider.getAttribute("aria-valuemin")).toBe("0");
    expect(slider.getAttribute("aria-valuemax")).toBe("100");
    expect(slider.getAttribute("aria-valuenow")).toBe("52");
    expect(screen.getAllByRole("img", { name: UJI_BRIDGE.name })).toHaveLength(2);
    expect(screen.getByText(copy.realTag)).toBeTruthy();
    slider.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(slider.getAttribute("aria-valuenow")).toBe("57");
    await userEvent.keyboard("{ArrowLeft}");
    expect(slider.getAttribute("aria-valuenow")).toBe("52");
    await userEvent.keyboard("{ArrowUp}");
    expect(slider.getAttribute("aria-valuenow")).toBe("57");
    await userEvent.keyboard("{ArrowDown}");
    expect(slider.getAttribute("aria-valuenow")).toBe("52");
  });

  it("jumps home/end, clamps at the ends and ignores unrelated keys", async () => {
    render(<SpotPostcardOverlay point={UJI_BRIDGE} fieldPhotoUrl="https://example.test/field.jpg" copy={copy} onClose={() => undefined} />);
    const slider = screen.getByRole("slider", { name: copy.postcardAriaLabel });
    slider.focus();
    await userEvent.keyboard("{Home}");
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
    await userEvent.keyboard("{ArrowLeft}");
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
    await userEvent.keyboard("{End}");
    expect(slider.getAttribute("aria-valuenow")).toBe("100");
    await userEvent.keyboard("{ArrowRight}");
    expect(slider.getAttribute("aria-valuenow")).toBe("100");
    await userEvent.keyboard("x");
    expect(slider.getAttribute("aria-valuenow")).toBe("100");
  });
});

describe("SpotPostcardOverlay split curtain pointer drag", () => {
  it("drags by pointer percentage and stops tracking after up/cancel", () => {
    render(<SpotPostcardOverlay point={UJI_BRIDGE} fieldPhotoUrl="https://example.test/field.jpg" copy={copy} onClose={() => undefined} />);
    const slider = screen.getByRole("slider", { name: copy.postcardAriaLabel });
    const frame = slider.parentElement;
    if (frame === null) throw new Error("split frame missing");
    const rect = vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(rectOf(200));
    fireEvent.pointerDown(slider, { clientX: 50, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("25");
    fireEvent.pointerMove(slider, { clientX: 150, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("75");
    fireEvent.pointerUp(slider, { pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 190, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("75");
    fireEvent.pointerDown(slider, { clientX: 20, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("10");
    fireEvent.pointerCancel(slider, { pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 190, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("10");
    rect.mockReturnValue(rectOf(0));
    fireEvent.pointerDown(slider, { clientX: 190, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("10");
  });
});
