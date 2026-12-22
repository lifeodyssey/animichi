/**
 * @vitest-environment jsdom
 *
 * SUT: the reload hydration of `AgentBridgeHost` — the persisted native
 * transcript restored on mount. The contracts: a resumed session renders
 * its past bubbles ahead of everything live without firing a single chat
 * turn, the handoff entry never hydrates (its conversation starts with
 * the handoff question), and live turns append after the restored rows
 * in exact chronological order.
 */

import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationHistorySnapshot } from "../../../src/platform/ports";
import { firstOf, flush, renderHost } from "./host-harness";

afterEach(cleanup);

const HISTORY: ConversationHistorySnapshot = {
  messages: [
    { id: "h-1", role: "user", text: "宇治の聖地を教えて" },
    { id: "h-2", role: "assistant", text: "宇治はユーフォの舞台です" },
  ],
};

function transcriptText(): string {
  return screen.getByRole("log").textContent;
}

function composer(): HTMLTextAreaElement {
  return firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" })) as HTMLTextAreaElement;
}

function withHistory(messages: ConversationHistorySnapshot | undefined) {
  const read = vi.fn(() => Promise.resolve(messages ?? { messages: [] }));
  return { readConversationHistory: read, read };
}

describe("the reload hydration", () => {
  it("restores the persisted transcript on mount with zero sends", async () => {
    const { readConversationHistory, read } = withHistory(HISTORY);
    const { workbench } = renderHost({ unseeded: true, gatewayExtra: { readConversationHistory } });
    await flush();
    await flush();
    const transcript = transcriptText();
    expect(transcript).toContain("宇治の聖地を教えて");
    expect(transcript).toContain("宇治はユーフォの舞台です");
    expect(transcript.indexOf("宇治の聖地を教えて")).toBeLessThan(transcript.indexOf("宇治はユーフォの舞台です"));
    expect(workbench.sentMessages).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("never hydrates the handoff entry — its conversation starts with the question", async () => {
    const { readConversationHistory, read } = withHistory(HISTORY);
    renderHost({ unseeded: true, initialUserMessage: "宇治の聖地を教えて", gatewayExtra: { readConversationHistory } });
    await flush();
    await flush();
    expect(read).not.toHaveBeenCalled();
    expect(transcriptText()).toContain("宇治の聖地を教えて");
  });

  it("a live turn after hydration appends after the restored rows", async () => {
    const { readConversationHistory } = withHistory(HISTORY);
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory } });
    await flush();
    await flush();
    await userEvent.type(composer(), "follow up{enter}");
    await flush();
    const transcript = transcriptText();
    expect(transcript.indexOf("宇治はユーフォの舞台です")).toBeLessThan(transcript.indexOf("follow up"));
  });

  it("mounts an empty transcript for a session with no persisted rows", async () => {
    const { readConversationHistory } = withHistory(undefined);
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory } });
    await flush();
    await flush();
    expect(transcriptText()).not.toContain("宇治の聖地を教えて");
  });
});
