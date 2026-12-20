/**
 * @vitest-environment jsdom
 *
 * SUT: `TextInput` / `TextArea` (`src/components/ui/Field`) — the labelled
 * form controls. Behavioural contracts: the visible label is the accessible
 * name, an error flips `aria-invalid` and shows the message, the helper is
 * always readable, disabled/readOnly/loading refuse edits, and the textarea
 * really renders a `<textarea>` with its caller's rows.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { TextArea, TextInput } from "../../../src/components/ui/Field";

afterEach(cleanup);

describe("TextInput labelling", () => {
  it("is named by its visible label", () => {
    render(<TextInput label="出発地" />);
    expect(screen.getByLabelText("出発地").tagName).toBe("INPUT");
  });

  it("accepts typing like a native input", async () => {
    render(<TextInput label="出発地" />);
    const input = screen.getByLabelText("出発地");
    await userEvent.type(input, "宇治");
    expect((input as HTMLInputElement).value).toBe("宇治");
  });
});

describe("TextInput states", () => {
  it("shows the caller-controlled error and reports aria-invalid", () => {
    render(<TextInput label="出発地" error="入力してください" />);
    const input = screen.getByLabelText("出発地");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("入力してください")).toBeTruthy();
  });

  it("never reports invalid without an error", () => {
    render(<TextInput label="出発地" />);
    expect(screen.getByLabelText("出発地").getAttribute("aria-invalid")).not.toBe("true");
  });

  it("renders the helper hint", () => {
    render(<TextInput label="出発地" helper="駅名でも探せます" />);
    expect(screen.getByText("駅名でも探せます")).toBeTruthy();
  });

  it("disabled refuses interaction", async () => {
    render(<TextInput label="出発地" disabled />);
    const input = screen.getByLabelText("出発地");
    expect((input as HTMLInputElement).disabled).toBe(true);
    await userEvent.type(input, "宇治");
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("loading refuses edits and reports busy", async () => {
    render(<TextInput label="出発地" loading />);
    const input = screen.getByLabelText("出発地");
    expect(input.getAttribute("aria-busy")).toBe("true");
    expect(input.getAttribute("readonly")).not.toBeNull();
    await userEvent.type(input, "宇治");
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("readOnly refuses edits", async () => {
    render(<TextInput label="出発地" readOnly defaultValue="宇治駅" />);
    const input = screen.getByLabelText("出発地");
    expect(input.getAttribute("readonly")).not.toBeNull();
    await userEvent.type(input, "x");
    expect((input as HTMLInputElement).value).toBe("宇治駅");
  });

  it("carries the 44px tap hook", () => {
    render(<TextInput label="出発地" />);
    expect(screen.getByLabelText("出発地").className).toContain("ui-tap-input");
  });
});

describe("TextInput numeric posture", () => {
  it("tabularNums carries the tabular-figures class", () => {
    render(<TextInput label="歩行分数" tabularNums defaultValue="12" />);
    expect(screen.getByLabelText("歩行分数").className).toContain("tabular-nums");
  });
});

describe("TextArea", () => {
  it("renders a textarea named by its label", () => {
    render(<TextArea label="旅のメモ" />);
    expect(screen.getByLabelText("旅のメモ").tagName).toBe("TEXTAREA");
  });

  it("accepts typing like a native textarea", async () => {
    render(<TextArea label="旅のメモ" />);
    const area = screen.getByLabelText("旅のメモ");
    await userEvent.type(area, "寄り道したい");
    expect((area as HTMLTextAreaElement).value).toBe("寄り道したい");
  });

  it("reports its caller's rows", () => {
    render(<TextArea label="旅のメモ" rows={5} />);
    expect(screen.getByLabelText("旅のメモ").getAttribute("rows")).toBe("5");
  });

  it("shows the error with aria-invalid", () => {
    render(<TextArea label="旅のメモ" error="200文字以内で" />);
    expect(screen.getByLabelText("旅のメモ").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("200文字以内で")).toBeTruthy();
  });

  it("loading refuses edits and reports busy", async () => {
    render(<TextArea label="旅のメモ" loading />);
    const area = screen.getByLabelText("旅のメモ");
    expect(area.getAttribute("aria-busy")).toBe("true");
    expect(area.getAttribute("readonly")).not.toBeNull();
    await userEvent.type(area, "x");
    expect((area as HTMLTextAreaElement).value).toBe("");
  });
});
