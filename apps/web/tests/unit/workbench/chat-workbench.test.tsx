/**
 * @vitest-environment jsdom
 *
 * SUT: `ChatWorkbench` — the Progressive Option 1 AI Workbench.
 * Behavioral contracts:
 * - Act 1 (empty): quiet centered launchpad with starter rows, zero draft/map
 *   boxes, zero stacked text tab strip;
 * - Act 2 (populated): borderless conversation + hairline curated draft +
 *   right live map + floating pure-white gallery postcard (dismissible &
 *   re-opened on stop click);
 * - Cross-pane selection sync across draft and map;
 * - Below 1024px: single live map mounts ONLY when map drawer opens (never
 *   two simultaneous MapSurfacePort instances).
 */

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatWorkbench, type ChatWorkbenchProps } from "../../../src/components/workbench/ChatWorkbench";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import { sessionViewOf, UJI_BRIDGE, BYODOIN } from "../../../src/features/pilgrimage-stage/stories-fixtures";

afterEach(() => {
  cleanup();
  window.innerWidth = 1024;
});

function firstElement(nodes: HTMLElement[]): HTMLElement {
  const first = nodes[0];
  if (first === undefined) throw new Error("expected at least one element");
  return first;
}

function propsOf(overrides?: Partial<ChatWorkbenchProps>): ChatWorkbenchProps {
  return {
    copy: workbenchCopyFor("en"),
    view: sessionViewOf(),
    messages: [],
    guidance: "guidanceDraftReady",
    activePane: "conversation",
    onPaneChange: vi.fn(),
    onCommand: vi.fn(),
    onSendMessage: vi.fn(),
    onAttachScreenshots: vi.fn(),
    ...overrides,
  };
}

describe("Progressive Option 1 acts and zero stacked text tabs", () => {
  it("renders Act 1 quiet launchpad with starter rows and zero draft/map boxes when empty", async () => {
    const onSendMessage = vi.fn();
    render(<ChatWorkbench {...propsOf({ view: sessionViewOf({ clusters: [], stage: "idle" }), messages: [], guidance: "guidanceIdle", onSendMessage })} />);
    expect(document.querySelector("[data-workbench-act='launchpad']")).not.toBeNull();
    expect(document.getElementById("workbench-pane-draft")).toBeNull();
    expect(document.getElementById("workbench-pane-map")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    const starters = screen.getByRole("group", { name: "Suggested pilgrimage starters" }).querySelectorAll("button");
    expect(starters.length).toBe(3);
    await userEvent.click(firstElement(Array.from(starters)));
    expect(onSendMessage).toHaveBeenCalledTimes(1);
  });

  it("renders Act 2 progressive canvas split with zero stacked text tab strip", () => {
    render(<ChatWorkbench {...propsOf()} />);
    expect(document.querySelector("[data-workbench-act='canvas']")).not.toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(document.getElementById("workbench-pane-conversation")).not.toBeNull();
    expect(document.getElementById("workbench-pane-draft")?.textContent ?? "").toContain("宇治橋");
    expect(document.getElementById("workbench-pane-map")?.querySelector("[role='application']")).not.toBeNull();
  });

  it("shows the floating white-bordered postcard on Act 2, dismisses on ×, and reopens on stop selection", async () => {
    const onSelectPoint = vi.fn();
    render(<ChatWorkbench {...propsOf({ onSelectPoint })} />);
    expect(document.querySelector("[data-gallery-postcard]")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Close postcard" }));
    expect(document.querySelector("[data-gallery-postcard]")).toBeNull();
    const draft = document.getElementById("workbench-pane-draft");
    const stopBtn = draft?.querySelector("button[aria-pressed]");
    if (!(stopBtn instanceof HTMLElement)) throw new Error("stop button missing");
    await userEvent.click(stopBtn);
    expect(onSelectPoint).toHaveBeenCalled();
    expect(document.querySelector("[data-gallery-postcard]")).not.toBeNull();
  });
});

describe("responsive single-instance map drawer below 1024px", () => {
  it("below 1024px mounts zero live map until the map drawer opens, then closes on button click", async () => {
    window.innerWidth = 768;
    render(<ChatWorkbench {...propsOf()} />);
    expect(document.getElementById("workbench-pane-map")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "View map" }));
    expect(screen.getByRole("dialog", { name: "Pilgrimage map" })).toBeTruthy();
    expect(document.querySelectorAll("#workbench-pane-map").length).toBe(1);
    await userEvent.click(screen.getByRole("button", { name: "Close map" }));
    expect(screen.queryByRole("dialog", { name: "Pilgrimage map" })).toBeNull();
  });

  it("below 768px renders inline compact map preview and Escape closes the opened map sheet", async () => {
    window.innerWidth = 375;
    render(<ChatWorkbench {...propsOf()} />);
    expect(document.getElementById("workbench-pane-map")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Tap to open map/u }));
    expect(screen.getByRole("dialog", { name: "Pilgrimage map" })).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Pilgrimage map" })).toBeNull();
  });
});

describe("cross-pane selection sync", () => {
  it("the selected Point is pressed in the draft and current in the map list", () => {
    render(<ChatWorkbench {...propsOf({ selectedPointId: UJI_BRIDGE.id, onSelectPoint: vi.fn() })} />);
    const pressed = screen.getAllByRole("button", { pressed: true });
    expect(pressed.length).toBeGreaterThan(0);
    const current = document.querySelectorAll("[aria-current='location']");
    expect(current.length).toBeGreaterThan(0);
  });

  it("clicking a Point in the map list forwards onSelectPoint", async () => {
    const onSelectPoint = vi.fn();
    render(<ChatWorkbench {...propsOf({ onSelectPoint })} />);
    const map = document.getElementById("workbench-pane-map");
    const candidate = map?.querySelector(`[data-point-id='${BYODOIN.id}'] button`) ?? map?.querySelectorAll("button")[0];
    if (!(candidate instanceof HTMLElement)) throw new Error("no clickable point in the map pane");
    await userEvent.click(candidate);
    expect(onSelectPoint).toHaveBeenCalled();
  });

  it("a hoisted mapSlot replaces the default canvas", () => {
    render(<ChatWorkbench {...propsOf({ mapSlot: <div data-hoisted="">hoisted</div> })} />);
    expect(document.querySelectorAll("[data-hoisted]").length).toBe(1);
  });

  it("an unknown selected point falls back to the first stop's postcard", () => {
    const firstAnchor = sessionViewOf().clusters[0]?.anchorPoint;
    if (firstAnchor === undefined) throw new Error("fixture has no first stop");
    render(<ChatWorkbench {...propsOf({ selectedPointId: "not-in-draft" })} />);
    expect(document.querySelector("[data-gallery-postcard]")?.textContent ?? "").toContain(firstAnchor.name);
  });
});

describe("guidance and composer wiring", () => {
  it("renders exactly one fox guidance strip", () => {
    render(<ChatWorkbench {...propsOf({ guidance: "guidanceRecognizing" })} />);
    expect(screen.getAllByText("Recognizing the scene…").length).toBe(1);
  });

  it("the composer send button forwards trimmed text once", async () => {
    const onSendMessage = vi.fn();
    render(<ChatWorkbench {...propsOf({ onSendMessage })} />);
    const input = firstElement(screen.getAllByRole("textbox", { name: "Ask the fox" }));
    await userEvent.type(input, "Uji half day{Enter}");
    expect(onSendMessage).toHaveBeenCalledExactlyOnceWith("Uji half day");
  });

  it("shift+enter keeps a newline instead of sending", async () => {
    const onSendMessage = vi.fn();
    render(<ChatWorkbench {...propsOf({ onSendMessage })} />);
    const input = firstElement(screen.getAllByRole("textbox", { name: "Ask the fox" }));
    await userEvent.type(input, "line one{Shift>}{Enter}{/Shift}line two");
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it("busy posture disables the composer controls", () => {
    render(<ChatWorkbench {...propsOf({ busy: true })} />);
    const sendButtons = screen.getAllByRole("button", { name: "Send" });
    for (const button of sendButtons) expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});
