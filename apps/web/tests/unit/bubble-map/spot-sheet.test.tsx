/**
 * @vitest-environment jsdom
 */
import type { AnimeScene } from "@animichi/contract";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpotSheet } from "../../../src/features/bubble-map/SpotSheet";
import { bubbleMapCopyFor } from "../../../src/features/bubble-map/copy";

afterEach(cleanup);

const copy = bubbleMapCopyFor("en");

function scene(overrides: Partial<AnimeScene>): AnimeScene {
  return {
    id: "s1",
    name: "Suga Shrine Stairs",
    screenshot_url: "https://cdn.test/s1.jpg",
    shot_count: 5,
    lat: 35.68,
    lng: 139.71,
    city: "Tokyo",
    ...overrides,
  };
}

function renderSheet(scenes: readonly AnimeScene[], onClose = vi.fn()) {
  render(<SpotSheet region="Tokyo" scenes={scenes} copy={copy} onClose={onClose} />);
  return onClose;
}

describe("SpotSheet", () => {
  it("titles the sheet with the tapped region", () => {
    renderSheet([scene({})]);
    expect(screen.getByRole("dialog", { name: /Tokyo/ })).toBeTruthy();
  });

  it("renders the shot photo when the scene has a renderable url", () => {
    renderSheet([scene({})]);
    const img = screen.getByRole("img", { name: "Suga Shrine Stairs" });
    expect(img.tagName).toBe("IMG");
  });

  it("shows a photo-less spot gracefully instead of a blank sheet", () => {
    renderSheet([scene({ screenshot_url: null })]);
    expect(screen.getByText("Suga Shrine Stairs")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Suga Shrine Stairs" }).tagName).not.toBe("IMG");
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows an empty-area message when the region has no spots at all", () => {
    renderSheet([]);
    expect(screen.getByText(copy.sheetEmpty)).toBeTruthy();
  });

  it("closes when the close control is pressed", async () => {
    const onClose = renderSheet([scene({})]);
    await userEvent.click(screen.getByRole("button", { name: copy.close }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("SpotSheet accessibility", () => {
  it("closes when Escape is pressed and cleans up the listener on unmount", async () => {
    const onClose = vi.fn();
    const { unmount } = render(<SpotSheet region="Tokyo" scenes={[scene({})]} copy={copy} onClose={onClose} />);
    await userEvent.keyboard("a");
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    unmount();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("moves focus into the dialog on mount and when the region changes", () => {
    const onClose = vi.fn();
    const { rerender } = render(<SpotSheet region="Tokyo" scenes={[scene({})]} copy={copy} onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: /Tokyo/ });
    expect(dialog.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(dialog);

    const closeButton = screen.getByRole("button", { name: copy.close });
    closeButton.focus();
    expect(document.activeElement).toBe(closeButton);

    rerender(<SpotSheet region="Takayama" scenes={[]} copy={copy} onClose={onClose} />);
    expect(document.activeElement).toBe(screen.getByRole("dialog", { name: /Takayama/ }));
  });

  it("gives the close button a 24x24px minimum target size and focus-visible outline", () => {
    renderSheet([scene({})]);
    const closeButton = screen.getByRole("button", { name: copy.close });
    expect(closeButton.className).toContain("inline-flex");
    expect(closeButton.className).toContain("min-h-6");
    expect(closeButton.className).toContain("min-w-6");
    expect(closeButton.className).toContain("px-2");
    expect(closeButton.className).toContain("py-1");
    expect(closeButton.className).toContain("focus-visible:outline");
  });
});
