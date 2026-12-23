/**
 * @vitest-environment jsdom
 *
 * SUT: `WalkHero` — the full-bleed field compare stage. Behavior: renders
 * anime + field photos behind an accessible split slider (keyboard steps and
 * pointer drag), falls back to named placeholders when a frame is missing,
 * links back to the itinerary and shows the progress/episode tags.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WalkHero } from "../../../src/components/field-walk/WalkHero";
import type { WalkHeroProps } from "../../../src/components/field-walk/WalkHero";
import { walkCopy } from "../../../src/components/field-walk/lib/walk-copy";
import { compareLabels } from "../../../src/features/pilgrimage-stage/stories-copy";
import { UJI_BRIDGE } from "../../../src/features/pilgrimage-stage/stories-fixtures";

const labels = compareLabels("ja");

function propsOf(overrides?: Partial<WalkHeroProps>): WalkHeroProps {
  return {
    point: UJI_BRIDGE,
    animeUrl: "https://example.test/anime.jpg",
    fieldPhotoUrl: "https://example.test/field.jpg",
    labels,
    locale: "ja",
    backHref: "/routes/r1",
    progressText: "1 / 4 巡礼済",
    ...overrides,
  };
}

function rectOf(width: number): DOMRect {
  return { left: 0, top: 0, width, height: 300, right: width, bottom: 300, x: 0, y: 0, toJSON: () => ({}) };
}

beforeEach(() => {
  Element.prototype.setPointerCapture = () => undefined;
});
afterEach(cleanup);

describe("WalkHero layers and chrome", () => {
  it("renders both compare photos, the back link, progress and episode tags", () => {
    render(<WalkHero {...propsOf()} />);
    expect(screen.getByRole("region", { name: labels.postcardLabel ?? UJI_BRIDGE.name })).toBeTruthy();
    expect(screen.getByAltText(labels.animeFrameAlt).getAttribute("src")).toBe("https://example.test/anime.jpg");
    expect(screen.getByAltText(labels.fieldPhotoAlt).getAttribute("src")).toBe("https://example.test/field.jpg");
    const back = screen.getByRole("link", { name: walkCopy("backAriaLabel", "ja") });
    expect(back.getAttribute("href")).toBe("/routes/r1");
    expect(back.textContent).toContain(walkCopy("backLabel", "ja"));
    expect(screen.getByText("1 / 4 巡礼済")).toBeTruthy();
    expect(screen.getByText("アニメ原作 第5話")).toBeTruthy();
    expect(screen.getByText(walkCopy("heroFieldTag", "ja"))).toBeTruthy();
  });

  it("renders the named placeholders when neither photo exists", () => {
    render(<WalkHero {...propsOf({ animeUrl: "", fieldPhotoUrl: undefined })} />);
    expect(screen.getByText(labels.animePlaceholder)).toBeTruthy();
    expect(screen.getByText(labels.fieldPlaceholder)).toBeTruthy();
    expect(screen.queryByAltText(labels.animeFrameAlt)).toBeNull();
    expect(screen.queryByAltText(labels.fieldPhotoAlt)).toBeNull();
  });

  it("omits the episode suffix and falls back to the point name without a postcard label", () => {
    render(<WalkHero {...propsOf({ point: { ...UJI_BRIDGE, episode: undefined }, labels: { ...labels, postcardLabel: undefined } })} />);
    expect(screen.getByRole("region", { name: UJI_BRIDGE.name })).toBeTruthy();
    expect(screen.getByText(walkCopy("heroAnimeTag", "ja"))).toBeTruthy();
  });
});

describe("WalkHero split slider", () => {
  it("steps with arrows/home/end, clamps at the ends and ignores other keys", async () => {
    render(<WalkHero {...propsOf()} />);
    const slider = screen.getByRole("slider", { name: labels.sliderLabel });
    expect(slider.getAttribute("aria-valuemin")).toBe("0");
    expect(slider.getAttribute("aria-valuemax")).toBe("100");
    expect(slider.getAttribute("aria-valuenow")).toBe("52");
    slider.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(slider.getAttribute("aria-valuenow")).toBe("57");
    await userEvent.keyboard("{ArrowLeft}");
    expect(slider.getAttribute("aria-valuenow")).toBe("52");
    await userEvent.keyboard("{ArrowUp}");
    expect(slider.getAttribute("aria-valuenow")).toBe("57");
    await userEvent.keyboard("{ArrowDown}");
    expect(slider.getAttribute("aria-valuenow")).toBe("52");
    await userEvent.keyboard("{End}");
    expect(slider.getAttribute("aria-valuenow")).toBe("100");
    await userEvent.keyboard("{ArrowRight}");
    expect(slider.getAttribute("aria-valuenow")).toBe("100");
    await userEvent.keyboard("{Home}");
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
    await userEvent.keyboard("{ArrowLeft}");
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
    await userEvent.keyboard("x");
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
  });

  it("drags by pointer percentage and stops after pointer up or cancel", () => {
    render(<WalkHero {...propsOf()} />);
    const slider = screen.getByRole("slider", { name: labels.sliderLabel });
    const frame = slider.parentElement;
    if (frame === null) throw new Error("walk frame missing");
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
