/**
 * @vitest-environment jsdom
 *
 * SUT: `MapOverlayDrawer` dismissal — Escape closes an open drawer, Escape
 * while closed wires no listener at all, a click on the scrim closes while
 * a click inside the sheet stays open, and the close button emits onClose.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MapOverlayDrawer } from "../../../src/components/workbench/MapOverlayDrawer";
import type { WorkbenchCopy } from "../../../src/components/workbench/workbench-copy";

afterEach(cleanup);

function copyOf(): WorkbenchCopy {
  return { mapDrawerTitle: "地図", closeMapButton: "閉じる" } as WorkbenchCopy;
}

describe("MapOverlayDrawer dismissal", () => {
  it("Escape closes the open drawer", () => {
    const onClose = vi.fn();
    render(<MapOverlayDrawer open copy={copyOf()} onClose={onClose}><div>sheet</div></MapOverlayDrawer>);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("other keys leave the drawer open", () => {
    const onClose = vi.fn();
    render(<MapOverlayDrawer open copy={copyOf()} onClose={onClose}><div>sheet</div></MapOverlayDrawer>);
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closed drawers wire nothing — Escape is inert and nothing renders", () => {
    const onClose = vi.fn();
    const view = render(<MapOverlayDrawer open={false} copy={copyOf()} onClose={onClose}><div>sheet</div></MapOverlayDrawer>);
    expect(view.container.textContent).toBe("");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a scrim click closes while a click inside the sheet stays open", () => {
    const onClose = vi.fn();
    render(<MapOverlayDrawer open copy={copyOf()} onClose={onClose}><div>sheet body</div></MapOverlayDrawer>);
    const scrim = screen.getByRole("dialog");
    fireEvent.click(screen.getByText("sheet body"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(scrim);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the header close button emits onClose", async () => {
    const onClose = vi.fn();
    render(<MapOverlayDrawer open copy={copyOf()} onClose={onClose}><div>sheet</div></MapOverlayDrawer>);
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
