/**
 * @vitest-environment jsdom
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchBox } from "../../../src/components/home/SearchBox";
import { DoorwaySummary } from "../../../src/features/seo/DoorwaySummary";
import { renderWithLocale, setLanguages } from "../_i18n";

beforeEach(() => { setLanguages(["en-US"]); });
afterEach(cleanup);

/**
 * Keyboard focus ring markup for `SearchBox` and `DoorwaySummary` `SeamHandle`
 * (WCAG 2.2 SC 2.4.7 & SC 1.4.11).
 */
describe("SearchBox focus ring", () => {
  it("removes bare outline-none and applies focus-visible:focus-ring to input and submit button", () => {
    renderWithLocale(<SearchBox onSubmit={vi.fn()} />);
    const input = screen.getByRole("searchbox");
    const button = screen.getByRole("button");
    expect(input.className).not.toContain("outline-none");
    expect(input.className).toContain("focus-visible:focus-ring");
    expect(button.className).toContain("focus-visible:focus-ring");
  });
});

describe("DoorwaySummary comparison slider focus ring", () => {
  it("places the peer range input before the visible knob without overflow-hidden clipping", () => {
    renderWithLocale(<DoorwaySummary />);
    const slider = screen.getByRole("slider");
    const sliderContainer = slider.parentElement;
    const knob = slider.nextElementSibling?.nextElementSibling;
    expect(slider.className).toContain("peer");
    expect(sliderContainer?.className).not.toContain("overflow-hidden");
    expect(knob?.className).toContain("peer-focus-visible:focus-ring-press");
  });
});
