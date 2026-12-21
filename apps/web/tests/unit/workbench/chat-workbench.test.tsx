/**
 * @vitest-environment jsdom
 *
 * SUT: `ChatWorkbench` — the pure-props 3-pane composition. Behavioral
 * contracts: both pane surfaces render (progressive desktop grid + the
 * mobile single-pane arm), accessible pane landmarks exist, the ui-sdk tab
 * switcher swaps the mobile pane by keyboard and pointer, the selected
 * Point syncs across draft and map, and every verb leaves through
 * callbacks.
 */

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatWorkbench, type ChatWorkbenchProps } from "../../../src/components/workbench/ChatWorkbench";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import { sessionViewOf, UJI_BRIDGE, BYODOIN } from "../../../src/features/pilgrimage-stage/stories-fixtures";

afterEach(cleanup);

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

describe("pane landmarks and progressive surfaces", () => {
  it("renders exactly one landmark per pane — never duplicated across responsive arms", () => {
    render(<ChatWorkbench {...propsOf()} />);
    for (const pane of ["conversation", "draft", "map"]) {
      expect(document.getElementById(`workbench-pane-${pane}`)).not.toBeNull();
    }
    expect(document.querySelectorAll("[id^='workbench-pane-']").length).toBe(3);
  });

  it("every pane body renders in the one responsive grid", () => {
    render(<ChatWorkbench {...propsOf()} />);
    const draft = document.getElementById("workbench-pane-draft");
    expect(draft?.textContent ?? "").toContain("宇治橋");
    const map = document.getElementById("workbench-pane-map");
    expect(map?.querySelector("[role='application']")).not.toBeNull();
    const conversation = document.getElementById("workbench-pane-conversation");
    expect(conversation?.textContent ?? "").toContain("Start planning your pilgrimage");
  });

  it("only the active pane carries the mobile-visible display arm", () => {
    render(<ChatWorkbench {...propsOf({ activePane: "draft" })} />);
    const draft = document.getElementById("workbench-pane-draft");
    expect(draft?.classList.contains("max-lg:flex")).toBe(true);
    expect(draft?.classList.contains("max-lg:hidden")).toBe(false);
    expect(draft?.textContent ?? "").toContain("宇治橋");
    const conversation = document.getElementById("workbench-pane-conversation");
    expect(conversation?.classList.contains("max-lg:hidden")).toBe(true);
  });

  it("the pane switcher lists the three panes as a keyboard-reachable tablist", () => {
    render(<ChatWorkbench {...propsOf()} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Chat", "Draft", "Map"]);
    expect(screen.getByRole("tablist", { name: "Workbench panes" })).toBeTruthy();
  });

  it("selecting the Draft tab forwards the pane change upward", async () => {
    const onPaneChange = vi.fn();
    render(<ChatWorkbench {...propsOf({ onPaneChange })} />);
    await userEvent.click(firstElement(screen.getAllByRole("tab", { name: "Draft" })));
    expect(onPaneChange).toHaveBeenCalledWith("draft", expect.anything());
  });

  it("arrow keys move across the pane switcher (full keyboard path)", async () => {
    const onPaneChange = vi.fn();
    render(<ChatWorkbench {...propsOf({ onPaneChange })} />);
    const chatTab = firstElement(screen.getAllByRole("tab", { name: "Chat" }));
    chatTab.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(onPaneChange).toHaveBeenCalledWith("draft", expect.anything());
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
    render(<ChatWorkbench {...propsOf({ onSelectPoint, activePane: "map" })} />);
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
