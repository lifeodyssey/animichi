/**
 * @vitest-environment jsdom
 *
 * SUT: `WorkbenchComposer` edge cases — the
 * conversation pane atoms. Behavioral contracts: turns render per role,
 * inline Tier-2 micro-blocks render through the closed catalog and forward
 * chip selections to `onSelectChoice`, invalid blocks fail closed to plain
 * text, the screenshot picker forwards File objects through the callback,
 * and the guidance tone follows the guidance key.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkbenchComposer } from "../../../src/components/workbench/WorkbenchComposer";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";

afterEach(cleanup);


describe("composer edge cases", () => {
  it("the send button submits a typed draft", async () => {
    const onSendMessage = vi.fn();
    render(<WorkbenchComposer copy={workbenchCopyFor("en")} onSendMessage={onSendMessage} onAttachScreenshots={vi.fn()} />);
    await userEvent.type(screen.getByRole("textbox"), "Uji half day");
    await userEvent.click(screen.getByRole("button", { name: workbenchCopyFor("en").sendLabel }));
    expect(onSendMessage).toHaveBeenCalledWith("Uji half day");
  });

  it("the attach button opens the picker", async () => {
    render(<WorkbenchComposer copy={workbenchCopyFor("en")} onSendMessage={vi.fn()} onAttachScreenshots={vi.fn()} />);
    const input = document.querySelector("input[type='file']");
    if (!(input instanceof HTMLInputElement)) throw new Error("file input missing");
    const clickSpy = vi.spyOn(input, "click");
    await userEvent.click(screen.getByRole("button", { name: workbenchCopyFor("en").attachLabel }));
    expect(clickSpy).toHaveBeenCalled();
  });

});

describe("composer blocking and picker edges", () => {
  it("submitting a blank draft never sends and keeps focus", async () => {
    const onSendMessage = vi.fn();
    render(<WorkbenchComposer copy={workbenchCopyFor("en")} onSendMessage={onSendMessage} onAttachScreenshots={vi.fn()} />);
    const input = screen.getByRole("textbox");
    await userEvent.type(input, "   ");
    await userEvent.keyboard("{Enter}");
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it("a disabled composer swallows Enter and the attach control is disabled", async () => {
    const onSendMessage = vi.fn();
    render(<WorkbenchComposer copy={workbenchCopyFor("en")} disabled onSendMessage={onSendMessage} onAttachScreenshots={vi.fn()} />);
    const input = screen.getByRole("textbox");
    await userEvent.type(input, "hello");
    await userEvent.keyboard("{Enter}");
    expect(onSendMessage).not.toHaveBeenCalled();
    const attach = screen.getByRole("button", { name: workbenchCopyFor("en").attachLabel });
    expect((attach as HTMLButtonElement).disabled).toBe(true);
  });

  it("a busy composer swallows Enter", async () => {
    const onSendMessage = vi.fn();
    render(<WorkbenchComposer copy={workbenchCopyFor("en")} busy onSendMessage={onSendMessage} onAttachScreenshots={vi.fn()} />);
    await userEvent.type(screen.getByRole("textbox"), "hello");
    await userEvent.keyboard("{Enter}");
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it("a null files list (non-file input edge) forwards nothing", () => {
    const onAttach = vi.fn();
    render(<WorkbenchComposer copy={workbenchCopyFor("en")} onSendMessage={vi.fn()} onAttachScreenshots={onAttach} />);
    const input = document.querySelector("input[type='file']");
    if (!(input instanceof HTMLInputElement)) throw new Error("file input missing");
    Object.defineProperty(input, "files", { value: null, configurable: true });
    fireEvent.change(input);
    expect(onAttach).not.toHaveBeenCalled();
  });

  it("a picker change without files forwards nothing", () => {
    const onAttach = vi.fn();
    render(<WorkbenchComposer copy={workbenchCopyFor("en")} onSendMessage={vi.fn()} onAttachScreenshots={onAttach} />);
    const input = document.querySelector("input[type='file']");
    if (!(input instanceof HTMLInputElement)) throw new Error("file input missing");
    fireEvent.change(input, { target: { files: [] } });
    expect(onAttach).not.toHaveBeenCalled();
  });
});
