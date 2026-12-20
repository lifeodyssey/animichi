/**
 * @vitest-environment jsdom
 *
 * SUT: the ChatInput restoration state machine — the three Devin-review bugs
 * (PRRT_kwDOQfXFOM7GsQaK / ...sQar / ...sQbU) plus the turn-retry.browser.ts
 * multi-failure-then-success chain. Every scenario drives the real component
 * through rerendered props exactly the way ChatPage recomputes them: a failed
 * turn surfaces `sendFailed` with its error instance, a retry clears the
 * failure surface while `busy` runs, and success lifts both.
 *
 * test-type: unit.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatInput } from "../../../src/features/chat/components/ChatInput";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { CHAT_DRAFT_KEY } from "../../../src/features/chat/lib/draft-storage";

const ja = chatDictFor("ja");
const QUESTION = "宇治の聖地を探して";
const EDITED = "宇治の聖地を探して、階段なしで";

beforeEach(() => { sessionStorage.clear(); });
afterEach(cleanup);

function field(): HTMLTextAreaElement {
  return screen.getByRole<HTMLTextAreaElement>("textbox");
}

function sendKey(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: ja.send });
}

type InputProps = Parameters<typeof ChatInput>[0];

function propsOf(overrides: Partial<InputProps> = {}): InputProps {
  return { dict: ja, disabled: false, retryCount: 0, onSend: vi.fn(), ...overrides };
}

/** The busy turn an actual retry runs: the recovery wiring counts every
 * retry the visitor starts, and only that count moving past what the restore
 * saw arms the settlement. */
function retryBusyProps(retryCount: number, onSend: (text: string) => void): InputProps {
  return propsOf({ onSend, busy: true, retryCount });
}

function retryDoneProps(retryCount: number, onSend: (text: string) => void): InputProps {
  return propsOf({ onSend, retryCount });
}

function failureProps(error: Error, overrides: Partial<InputProps> = {}): InputProps {
  return propsOf({ sendFailed: true, failedError: error, failedQuestion: QUESTION, ...overrides });
}

function typeAndSend(onSend: ReturnType<typeof vi.fn>): void {
  fireEvent.change(field(), { target: { value: QUESTION } });
  fireEvent.click(sendKey());
  expect(onSend).toHaveBeenCalledWith(QUESTION);
}

function storedDraft(): string {
  return sessionStorage.getItem(CHAT_DRAFT_KEY) ?? "";
}

describe("PRRT...sQaK: a failed retry never overwrites the visitor's edit", () => {
  it("keeps the edited draft in the field and in storage when the retry fails", () => {
    const onSend = vi.fn();
    const firstError = new Error("first");
    const retryError = new Error("retry");
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    typeAndSend(onSend);
    view.rerender(<ChatInput {...failureProps(firstError)} />);
    expect(field().value).toBe(QUESTION);
    fireEvent.change(field(), { target: { value: EDITED } });
    // The retry runs outside the composer: the failure surface lifts, then
    // the turn is in flight — no composer send re-arms `sent`.
    view.rerender(<ChatInput {...retryBusyProps(1, onSend)} />);
    view.rerender(<ChatInput {...failureProps(retryError, { retryCount: 1 })} />);
    expect(field().value).toBe(EDITED);
    expect(storedDraft()).toBe(EDITED);
  });

  it("refills over its own untouched restoration when a consecutive retry fails", () => {
    const onSend = vi.fn();
    const firstError = new Error("first");
    const retryError = new Error("retry");
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    typeAndSend(onSend);
    view.rerender(<ChatInput {...failureProps(firstError)} />);
    view.rerender(<ChatInput {...retryBusyProps(1, onSend)} />);
    view.rerender(<ChatInput {...failureProps(retryError, { retryCount: 1 })} />);
    expect(field().value).toBe(QUESTION);
  });
});

describe("PRRT...sQar: a failed question is never hidden as answered", () => {
  it("keeps the restored question visible with no mask, whatever the transcript says", () => {
    const onSend = vi.fn();
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    typeAndSend(onSend);
    view.rerender(<ChatInput {...failureProps(new Error("stream aborted"))} />);
    expect(field().value).toBe(QUESTION);
    // Nothing masks it: there is no derived echo at all, so unrelated
    // re-renders of the same failure state show the same words.
    view.rerender(<ChatInput {...failureProps(new Error("stream aborted"))} />);
    expect(field().value).toBe(QUESTION);
  });

  it("refills a repeated identical question whose own attempt failed", () => {
    const onSend = vi.fn();
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    typeAndSend(onSend);
    // The first asking of the question succeeds: no failure surface at all.
    view.rerender(<ChatInput {...propsOf({ onSend, busy: true })} />);
    view.rerender(<ChatInput {...propsOf({ onSend })} />);
    expect(field().value).toBe("");
    // The visitor asks the identical question again and this attempt fails.
    fireEvent.change(field(), { target: { value: QUESTION } });
    fireEvent.click(sendKey());
    view.rerender(<ChatInput {...failureProps(new Error("second attempt failed"))} />);
    expect(field().value).toBe(QUESTION);
  });
});

describe("PRRT...sQbU: a successful retry clears the draft itself", () => {
  it("clears the underlying state on success so no later turn resurrects it", () => {
    const onSend = vi.fn();
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    typeAndSend(onSend);
    view.rerender(<ChatInput {...failureProps(new Error("first"))} />);
    view.rerender(<ChatInput {...retryBusyProps(1, onSend)} />);
    view.rerender(<ChatInput {...retryDoneProps(1, onSend)} />);
    expect(field().value).toBe("");
    expect(storedDraft()).toBe("");
    // A non-composer turn (the Arrange button) sends without touching the
    // composer: the cleared draft stays cleared through its whole lifecycle.
    view.rerender(<ChatInput {...propsOf({ onSend, busy: true })} />);
    view.rerender(<ChatInput {...propsOf({ onSend })} />);
    expect(field().value).toBe("");
  });

  it("preserves the visitor's edit when the retry succeeds", () => {
    const onSend = vi.fn();
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    typeAndSend(onSend);
    view.rerender(<ChatInput {...failureProps(new Error("first"))} />);
    fireEvent.change(field(), { target: { value: EDITED } });
    view.rerender(<ChatInput {...retryBusyProps(1, onSend)} />);
    view.rerender(<ChatInput {...retryDoneProps(1, onSend)} />);
    expect(field().value).toBe(EDITED);
  });
});

describe("turn-retry chain: failures, a reload, then success", () => {
  it("adopts the parked draft after a reload and clears it on the eventual success", () => {
    // The reload: a fresh component reads the draft the failed turn parked,
    // with no memory of ever placing it there.
    sessionStorage.setItem(CHAT_DRAFT_KEY, QUESTION);
    const onSend = vi.fn();
    const error = new Error("d5");
    const view = render(<ChatInput {...failureProps(error, { onSend })} />);
    expect(field().value).toBe(QUESTION);
    view.rerender(<ChatInput {...retryBusyProps(1, onSend)} />);
    view.rerender(<ChatInput {...retryDoneProps(1, onSend)} />);
    expect(field().value).toBe("");
    expect(storedDraft()).toBe("");
  });

  it("clears an untouched restoration after two consecutive failed retries then success", () => {
    const onSend = vi.fn();
    const firstError = new Error("first");
    const secondError = new Error("second");
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    typeAndSend(onSend);
    view.rerender(<ChatInput {...failureProps(firstError)} />);
    expect(field().value).toBe(QUESTION);
    // First retry: refused for the day — surface lifts, turn runs, fails again.
    view.rerender(<ChatInput {...retryBusyProps(1, onSend)} />);
    view.rerender(<ChatInput {...failureProps(secondError, { retryCount: 1 })} />);
    expect(field().value).toBe(QUESTION);
    // Second retry the day after: the same chain again, but the turn succeeds.
    view.rerender(<ChatInput {...retryBusyProps(2, onSend)} />);
    view.rerender(<ChatInput {...retryDoneProps(2, onSend)} />);
    expect(field().value).toBe("");
    expect(storedDraft()).toBe("");
  });

});

describe("drafts no retry ever earned the clearing of", () => {
  it("never clears a draft whose restore was never followed by a running turn", () => {
    const onSend = vi.fn();
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    typeAndSend(onSend);
    view.rerender(<ChatInput {...failureProps(new Error("first"))} />);
    expect(field().value).toBe(QUESTION);
    // The failure surface lifts without any retry — e.g. the quota day rolled
    // over on its own: no turn ran, so nothing is owed a clearing.
    view.rerender(<ChatInput {...propsOf({ onSend })} />);
    expect(field().value).toBe(QUESTION);
  });

  it("keeps the draft after a quota release that lifted the failure without retrying", () => {
    const onSend = vi.fn();
    const quotaError = new Error("quota");
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    typeAndSend(onSend);
    // The send goes busy and fails on the quota: the busy observation armed
    // the machine before the failure disarmed it again — that disarm is the
    // whole point of PRRT_kwDOQfXFOM7Gs8UG.
    view.rerender(<ChatInput {...failureProps(quotaError)} />);
    expect(field().value).toBe(QUESTION);
    // The quota day rolls over and clears the error without any retry: the
    // restored draft is the visitor's unanswered question and stays put.
    view.rerender(<ChatInput {...propsOf({ onSend })} />);
    expect(field().value).toBe(QUESTION);
    expect(storedDraft()).toBe(QUESTION);
  });

  it("never erases the restored draft when an unrelated Arrange turn succeeds", () => {
    const onSend = vi.fn();
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    // The search succeeds, then the follow-up fails and restores its words.
    typeAndSend(onSend);
    view.rerender(<ChatInput {...propsOf({ onSend, busy: true })} />);
    view.rerender(<ChatInput {...propsOf({ onSend })} />);
    fireEvent.change(field(), { target: { value: QUESTION } });
    fireEvent.click(sendKey());
    view.rerender(<ChatInput {...failureProps(new Error("follow-up failed"))} />);
    expect(field().value).toBe(QUESTION);
    // Arrange is not a retry of the failed follow-up: its retry count never
    // moves, so neither its busy nor its success may touch the draft.
    view.rerender(<ChatInput {...propsOf({ onSend, busy: true })} />);
    view.rerender(<ChatInput {...propsOf({ onSend })} />);
    expect(field().value).toBe(QUESTION);
    expect(storedDraft()).toBe(QUESTION);
  });
});

describe("batched retry outcomes: the busy render never commits", () => {
  it("clears the draft when a fast retry succeeds inside one React batch", () => {
    const onSend = vi.fn();
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    typeAndSend(onSend);
    view.rerender(<ChatInput {...failureProps(new Error("first"))} />);
    expect(field().value).toBe(QUESTION);
    // `@ai-sdk/react` 4.0.211 batches the whole fast retry into one commit:
    // the count moves straight to its success with no busy render in between,
    // so the count itself is the only evidence the retry ever ran.
    view.rerender(<ChatInput {...retryDoneProps(1, onSend)} />);
    expect(field().value).toBe("");
    expect(storedDraft()).toBe("");
  });

  it("keeps the draft when a failed retry is followed by an unrelated Arrange", () => {
    const onSend = vi.fn();
    const firstError = new Error("first");
    const retryError = new Error("retry failed");
    const view = render(<ChatInput {...propsOf({ onSend })} />);
    typeAndSend(onSend);
    view.rerender(<ChatInput {...failureProps(firstError)} />);
    expect(field().value).toBe(QUESTION);
    // The retry fails — batched or not, its count is consumed by the failure
    // so nothing later can mistake it for a retry still owed a settlement.
    view.rerender(<ChatInput {...failureProps(retryError, { retryCount: 1 })} />);
    expect(field().value).toBe(QUESTION);
    // Arrange runs busy and succeeds while the count stays where the failed
    // retry left it: no new retry evidence, so the draft is untouchable.
    view.rerender(<ChatInput {...propsOf({ onSend, busy: true, retryCount: 1 })} />);
    view.rerender(<ChatInput {...propsOf({ onSend, retryCount: 1 })} />);
    expect(field().value).toBe(QUESTION);
    expect(storedDraft()).toBe(QUESTION);
  });
});
