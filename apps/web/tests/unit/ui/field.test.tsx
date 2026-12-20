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

describe("TextInput identity wiring", () => {
  it("a caller-provided id keeps the label association intact", () => {
    render(<TextInput label="出発地" id="departure" />);
    const input = screen.getByLabelText("出発地");
    expect(input.getAttribute("id")).toBe("departure");
  });

  it("a caller-provided id keeps the helper linked through aria-describedby", () => {
    render(<TextInput label="出発地" id="departure" helper="駅名を入力" />);
    const input = screen.getByLabelText("出発地");
    const helperId = screen.getByText("駅名を入力").getAttribute("id");
    expect(helperId).toBeTruthy();
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(helperId);
  });

  it("a caller-provided id keeps the error linked through aria-describedby", () => {
    render(<TextInput label="出発地" id="departure" error="入力してください" />);
    const input = screen.getByLabelText("出発地");
    const errorId = screen.getByText("入力してください").closest("p")?.getAttribute("id") ?? screen.getByText("入力してください").getAttribute("id");
    expect(errorId).toBeTruthy();
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(errorId);
  });

  it("a caller aria-describedby token is merged, never clobbered, alongside the generated description id", () => {
    render(<TextInput label="出発地" helper="駅名を入力" aria-describedby="extra-hint" />);
    const input = screen.getByLabelText("出発地");
    const helperId = screen.getByText("駅名を入力").getAttribute("id");
    const tokens = input.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(tokens).toContain("extra-hint");
    expect(tokens).toContain(helperId);
  });

  it("the same merging holds for TextArea", () => {
    render(<TextArea label="メモ" id="memo" aria-describedby="extra-hint" />);
    const area = screen.getByLabelText("メモ");
    expect(area.getAttribute("id")).toBe("memo");
    expect(area.getAttribute("aria-describedby")?.split(" ")).toContain("extra-hint");
  });
});

describe("loading enforcement cannot be clobbered", () => {
  it("TextInput keeps readOnly and aria-busy even when the caller passes readOnly false", () => {
    render(<TextInput label="出発" loading readOnly={false} />);
    const input = screen.getByLabelText("出発");
    expect(input.getAttribute("readonly")).not.toBeNull();
    expect(input.getAttribute("aria-busy")).toBe("true");
  });

  it("TextArea keeps readOnly and aria-busy even when the caller passes readOnly false", () => {
    render(<TextArea label="メモ" loading readOnly={false} />);
    const area = screen.getByLabelText("メモ");
    expect(area.getAttribute("readonly")).not.toBeNull();
    expect(area.getAttribute("aria-busy")).toBe("true");
  });
});
