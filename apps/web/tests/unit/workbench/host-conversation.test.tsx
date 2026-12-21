/**
 * @vitest-environment jsdom
 *
 * SUT: `AgentBridgeHost`'s conversation timeline — the interleaving the r9
 * agent turns need: user bubbles and assistant answers ordered by when they
 * happened, a streaming re-emission updating its one bubble in place, and
 * the session's own upsert contract underneath it. These are the shapes
 * that decide whether a real agent conversation reads as a dialogue.
 */

import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import type { SessionStreamTransport } from "../../../src/platform/ports";
import type { MemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { firstOf, flush, renderHost } from "./host-harness";

afterEach(cleanup);

const TURN_ONE: readonly SessionStreamPartV2[] = [{ type: "assistant_message", messageId: "turn-1/response", text: "first answer" }];

/* The stream door is long-lived (one transport per session): each send
 * pushes that turn's parts into the SAME queue the session consumes, keyed
 * by how many sends have fired — the real agent adapter's exact shape. */
function perTurnGateway(base: MemoryWorkbenchGateway, answers: readonly (readonly SessionStreamPartV2[])[]): MemoryWorkbenchGateway {
  let sends = 0;
  const buffered: SessionStreamPartV2[] = [];
  const waiting: ((part: SessionStreamPartV2) => void)[] = [];
  const push = (part: SessionStreamPartV2): void => {
    const next = waiting.shift();
    if (next) next(part);
    else buffered.push(part);
  };
  const transport: SessionStreamTransport = {
    parts: (async function* () {
      for (;;) {
        const part = buffered.shift() ?? await new Promise<SessionStreamPartV2>((resolve) => { waiting.push(resolve); });
        yield part;
      }
    })(),
    send: () => { for (const part of answers[sends] ?? []) push(part); sends += 1; return Promise.resolve(); },
    close: () => undefined,
  };
  return Object.create(base, { openSessionStream: { value: () => Promise.resolve(transport) } }) as MemoryWorkbenchGateway;
}

function composer(): HTMLTextAreaElement {
  return firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" })) as HTMLTextAreaElement;
}

/* The transcript is one polite log region whose turns stack in DOM order,
 * so reading its flattened text and comparing offsets IS the visible order. */
function transcriptText(): string {
  return screen.getByRole("log").textContent;
}

describe("the conversation timeline interleaves user turns and answers", () => {
  it("the first turn's answer lands between the two user bubbles", async () => {
    renderHost({ gatewayWrap: perTurnGateway, answers: [TURN_ONE, []] });
    await flush();
    await userEvent.type(composer(), "first question{enter}");
    await flush();
    await userEvent.type(composer(), "second question{enter}");
    await flush();
    const transcript = transcriptText();
    expect(transcript.indexOf("first answer")).toBeGreaterThan(transcript.indexOf("first question"));
    expect(transcript.indexOf("second question")).toBeGreaterThan(transcript.indexOf("first answer"));
  });

  it("a re-emitted assistant id updates its bubble in place rather than appending", async () => {
    const parts: readonly SessionStreamPartV2[] = [
      { type: "assistant_message", messageId: "turn-1/response", text: "partial" },
      { type: "assistant_message", messageId: "turn-1/response", text: "partial complete" },
    ];
    renderHost({ gatewayWrap: perTurnGateway, answers: [parts] });
    await flush();
    await userEvent.type(composer(), "question{enter}");
    await flush();
    expect(screen.queryByText("partial")).toBeNull();
    expect(screen.getAllByText("partial complete")).toHaveLength(1);
  });

  it("an answer named by a new id appends as its own bubble", async () => {
    const parts: readonly SessionStreamPartV2[] = [
      { type: "assistant_message", messageId: "turn-1/response", text: "first answer" },
      { type: "assistant_message", messageId: "turn-2/response", text: "second answer" },
    ];
    renderHost({ gatewayWrap: perTurnGateway, answers: [parts] });
    await flush();
    await userEvent.type(composer(), "question{enter}");
    await flush();
    expect(screen.getByText("first answer")).toBeTruthy();
    expect(screen.getByText("second answer")).toBeTruthy();
  });
});
