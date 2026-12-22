/**
 * @vitest-environment jsdom
 *
 * SUT: `ChatTranscript`, `WorkbenchComposer`, `FoxGuidance` — the
 * conversation pane atoms. Behavioral contracts: turns render per role,
 * inline Tier-2 micro-blocks render through the closed catalog and forward
 * chip selections to `onSelectChoice`, invalid blocks fail closed to plain
 * text, the screenshot picker forwards File objects through the callback,
 * and the guidance tone follows the guidance key.
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatTranscript, type WorkbenchMessage } from "../../../src/components/workbench/ChatTranscript";
import { FoxGuidance, foxGuidanceToneOf } from "../../../src/components/workbench/FoxGuidance";
import { WorkbenchComposer } from "../../../src/components/workbench/WorkbenchComposer";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";

afterEach(cleanup);

function mustFilePicker(container: HTMLElement): HTMLInputElement {
  const picker = container.querySelector("input[type='file']");
  if (!(picker instanceof HTMLInputElement)) throw new Error("file picker missing");
  return picker;
}

const COPY = workbenchCopyFor("en");

function clarifyBlock() {
  return { kind: "ClarifyChoiceChips" as const, question: "Half day or full day?", choices: [{ id: "half", label: "Half day" }, { id: "full", label: "Full day" }] };
}

describe("ChatTranscript turns", () => {
  it("renders the empty invitation when nothing has been said", () => {
    render(<ChatTranscript copy={COPY} messages={[]} microBlocks={[]} />);
    expect(screen.getByText("Start planning your pilgrimage")).toBeTruthy();
  });

  it("renders user and assistant turns with their speaker labels", () => {
    const messages: WorkbenchMessage[] = [
      { id: "t-1", role: "user", text: "Uji half day" },
      { id: "t-2", role: "assistant", text: "Here is the plan" },
    ];
    render(<ChatTranscript copy={COPY} messages={messages} microBlocks={[]} />);
    expect(screen.getByText("Uji half day")).toBeTruthy();
    expect(screen.getByText("Here is the plan")).toBeTruthy();
    expect(screen.getByText("You")).toBeTruthy();
    expect(screen.getByText("The fox")).toBeTruthy();
  });

  it("renders inline clarify chips and forwards the choice id to onSelectChoice", async () => {
    const onSelectChoice = vi.fn();
    render(<ChatTranscript copy={COPY} messages={[]} microBlocks={[clarifyBlock()]} onSelectChoice={onSelectChoice} />);
    /* The renderer subsystem loads on demand: the chips appear once the
     * lazy catalog module resolves, exactly as they do on a first answer. */
    await waitFor(() => { expect(screen.queryByText("Half day or full day?")).not.toBeNull(); });
    await userEvent.click(screen.getByRole("button", { name: "Half day" }));
    expect(onSelectChoice).toHaveBeenCalledExactlyOnceWith("half");
  });

  it("renders other catalog blocks inline (transit strip)", async () => {
    const strip = { kind: "TransitWalkStrip" as const, transitMinutes: 12, walkMinutes: 9 };
    render(<ChatTranscript copy={COPY} messages={[]} microBlocks={[strip]} />);
    await waitFor(() => { expect(document.querySelector("[data-micro-block='TransitWalkStrip']")).not.toBeNull(); });
  });

  it("fails closed to plain text for a payload outside the catalog", async () => {
    const hostile = { kind: "TransitWalkStrip", transitMinutes: -1, walkMinutes: 0 };
    render(<ChatTranscript copy={COPY} messages={[]} microBlocks={[hostile as never]} />);
    await waitFor(() => { expect(document.querySelector("[data-micro-block-fallback]")).not.toBeNull(); });
  });
});

describe("WorkbenchComposer", () => {
  function renderComposer(overrides?: Partial<Parameters<typeof WorkbenchComposer>[0]>) {
    return render(
      <WorkbenchComposer copy={COPY} onSendMessage={vi.fn()} onAttachScreenshots={vi.fn()} {...overrides} />,
    );
  }

  it("a pasted screenshot selection forwards the File objects", () => {
    const onAttachScreenshots = vi.fn();
    const { container } = renderComposer({ onAttachScreenshots });
    const picker = mustFilePicker(container);
    const file = new File(["x"], "scene.png", { type: "image/png" });
    fireEvent.change(picker, { target: { files: [file] } });
    expect(onAttachScreenshots).toHaveBeenCalledExactlyOnceWith([file]);
  });

  it("clears the picker value so the same file can be chosen twice", () => {
    const onAttachScreenshots = vi.fn();
    const { container } = renderComposer({ onAttachScreenshots });
    const picker = mustFilePicker(container);
    const file = new File(["x"], "scene.png", { type: "image/png" });
    fireEvent.change(picker, { target: { files: [file] } });
    expect(picker.value).toBe("");
  });

  it("an empty draft cannot be sent", async () => {
    const onSendMessage = vi.fn();
    renderComposer({ onSendMessage });
    const button = screen.getByRole("button", { name: "Send" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByRole("textbox", { name: "Ask the fox" }), "   ");
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("the draft clears after sending", async () => {
    const onSendMessage = vi.fn();
    renderComposer({ onSendMessage });
    const input = screen.getByRole("textbox", { name: "Ask the fox" });
    await userEvent.type(input, "half day{Enter}");
    expect((input as HTMLTextAreaElement).value).toBe("");
  });
});

describe("FoxGuidance", () => {
  it("maps working stages to the working tone and rest to quiet", () => {
    expect(foxGuidanceToneOf("guidanceRecognizing")).toBe("working");
    expect(foxGuidanceToneOf("guidancePlanning")).toBe("working");
    expect(foxGuidanceToneOf("guidanceCurating")).toBe("working");
    expect(foxGuidanceToneOf("guidanceSaving")).toBe("working");
    expect(foxGuidanceToneOf("guidanceIdle")).toBe("quiet");
    expect(foxGuidanceToneOf("guidanceDraftReady")).toBe("quiet");
    expect(foxGuidanceToneOf("guidanceError")).toBe("alert");
  });

  it("announces the localized guidance through role=status", () => {
    render(<FoxGuidance guidance="guidanceError" copy={workbenchCopyFor("zh")} />);
    expect(screen.getByRole("status", { name: "狐狸的状态" })).toBeTruthy();
    expect(screen.getByText("进展不顺利，请再试一次")).toBeTruthy();
  });
});
