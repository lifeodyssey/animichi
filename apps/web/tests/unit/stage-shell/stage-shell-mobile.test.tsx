/**
 * @vitest-environment jsdom
 *
 * SUT: the phone chrome of `StageShell` — the hollow-centre top bar and the
 * 192×46px wordless capsule — plus the persistent canvas slot.
 *
 * Ways it could fail, written first:
 * 1. the capsule shows visible words, or a cell lacks its `aria-label` /
 *    `aria-current`;
 * 2. the capsule stays up while a text field holds focus (the virtual
 *    keyboard stacks on it), or stays hidden after focus leaves;
 * 3. a route that owns the screen cannot hide it;
 * 4. the top bar centre carries a title on the chat stage, or none on a
 *    secondary page;
 * 5. the canvas slot drops or re-creates the host's canvas element.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StageShell } from "../../../src/components/stage-shell/StageShell";
import { useStageShellChromeRequest } from "../../../src/components/stage-shell/StageShellChrome";
import { shellCopyRecord } from "../../../src/components/stage-shell/shell-copy";
import { isTextEntry } from "../../../src/components/stage-shell/use-text-entry-focus";
import { PinnedRouterContext } from "../_router";

const copy = shellCopyRecord("ja");

afterEach(cleanup);

function renderAt(at: string, child: React.ReactNode = <div>content</div>, canvas?: React.ReactNode) {
  return render(<PinnedRouterContext at={at}><StageShell copy={copy} canvas={canvas} onOpenSettings={vi.fn()}>{child}</StageShell></PinnedRouterContext>);
}

function FullScreen() {
  useStageShellChromeRequest({ hideMobileCapsule: true });
  return null;
}

function Probe() {
  const [count, setCount] = useState(0);
  return <button type="button" data-testid="probe" onClick={() => { setCount((c) => c + 1); }}>{count}</button>;
}

function capsule(): HTMLElement | null {
  return document.querySelector("[data-shell-capsule]");
}

describe("the 192×46px capsule", () => {
  it("is wordless, labels every cell and marks the current one", () => {
    renderAt("/routes");
    const pill = capsule();
    if (pill === null) throw new Error("capsule missing");
    expect(pill.textContent).toBe("");
    const cells = within(pill).getAllByRole("link");
    expect(cells.map((cell) => cell.getAttribute("aria-label"))).toEqual([copy.navChat, copy.navRoutes, copy.navWorks]);
    expect(cells.map((cell) => cell.getAttribute("aria-current"))).toEqual([null, "page", null]);
  });

  it("steps aside while a text field holds focus and returns after", () => {
    renderAt("/chat", <textarea aria-label="composer" />);
    fireEvent.focusIn(screen.getByRole("textbox", { name: "composer" }));
    expect(capsule()).toBeNull();
    fireEvent.focusOut(screen.getByRole("textbox", { name: "composer" }), { relatedTarget: document.body });
    expect(capsule()).not.toBeNull();
  });

  it("hides for a route that owns the whole screen", () => {
    renderAt("/chat", <FullScreen />);
    expect(capsule()).toBeNull();
  });

  it("hides on the field-walk route without any route request", () => {
    renderAt("/walk/11111111-1111-4111-8111-111111111111");
    expect(capsule()).toBeNull();
  });
});

describe("keyboard-raising targets", () => {
  it("counts text fields, never buttons or checkboxes", () => {
    const text = Object.assign(document.createElement("input"), { type: "email" });
    const box = Object.assign(document.createElement("input"), { type: "checkbox" });
    expect([isTextEntry(text), isTextEntry(document.createElement("textarea")), isTextEntry(box), isTextEntry(document.createElement("button")), isTextEntry(null)]).toEqual([true, true, false, false, false]);
  });
});

describe("the hollow-centre top bar", () => {
  it("keeps the centre empty on the chat stage", () => {
    renderAt("/chat");
    expect(within(screen.getByRole("banner")).queryByText(copy.navChat)).toBeNull();
  });

  it("titles a secondary page in its destination's name", () => {
    renderAt("/anime/12345");
    expect(within(screen.getByRole("banner")).getByText(copy.navWorks)).toBeTruthy();
  });

  it("offers a back-to-itinerary affordance on a route detail top bar", () => {
    renderAt("/routes/11111111-1111-4111-8111-111111111111");
    const bar = within(screen.getByRole("banner"));
    const back = bar.getByRole("link", { name: copy.routesBack });
    expect(back.getAttribute("href")).toBe("/routes");
  });

  it("offers the menu and a new pilgrimage, both labelled", () => {
    renderAt("/routes");
    const bar = within(screen.getByRole("banner"));
    expect(bar.getByRole("button", { name: copy.menuOpen })).toBeTruthy();
    expect(bar.getByRole("link", { name: copy.newChat }).getAttribute("href")).toBe("/chat");
  });
});

describe("the persistent canvas slot", () => {
  it("re-parents the exact canvas element across a content rerender", () => {
    const canvas = <div data-testid="canvas-node"><Probe /></div>;
    const view = renderAt("/chat", <div>a</div>, canvas);
    const before = screen.getByTestId("probe");
    expect(screen.getByRole("region", { name: copy.mapRegionLabel })).toBeTruthy();
    view.rerender(<PinnedRouterContext at="/chat"><StageShell copy={copy} canvas={canvas} onOpenSettings={vi.fn()}><div>b</div></StageShell></PinnedRouterContext>);
    expect(screen.getByTestId("probe")).toBe(before);
  });

  it("renders no map region without a canvas", () => {
    renderAt("/chat");
    expect(screen.queryByRole("region", { name: copy.mapRegionLabel })).toBeNull();
  });
});
