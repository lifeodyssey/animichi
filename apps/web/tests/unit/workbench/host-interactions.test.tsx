/**
 * @vitest-environment jsdom
 *
 * SUT: `AgentBridgeHost` cross-pane interactions. Behavioral contracts:
 * selecting a Point in the map pane highlights the synchronized draft
 * selection; the mobile tab switcher swaps the visible pane inside the
 * live host; a clarify chip dispatches an agent-traceable
 * `answer_clarification` into the live Session; and the composer send
 * path appends the visitor turn AND forwards the text into the Session's
 * own stream.
 */

import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { firstOf, flush, renderHost } from "./host-harness";

afterEach(cleanup);

const CLARIFY_PARTS: readonly SessionStreamPartV2[] = [
  { type: "micro_block", block: { kind: "ClarifyChoiceChips", question: "Which day?", choices: [{ id: "sat", label: "Saturday" }, { id: "sun", label: "Sunday" }] } },
];

function mustPointButton(pane: HTMLElement | null, name: string): HTMLElement {
  const buttons = Array.from(pane?.querySelectorAll("button") ?? []);
  const hit = buttons.find((button) => button.textContent.includes(name));
  if (hit === undefined) throw new Error(`no button labelled ${name} in the map pane`);
  return hit;
}

describe("cross-pane selection and the mobile switcher", () => {
  it("selecting a Point in the map list marks it current in the map AND pressed in the draft row", async () => {
    const { session } = renderHost();
    await flush();
    const mapPane = document.getElementById("workbench-pane-map");
    /* Point A is the cluster anchor: the draft row presses exactly for the
     * anchor selection, while the map list marks the same point current. */
    await userEvent.click(mustPointButton(mapPane, "Point A"));
    expect(document.querySelectorAll("[aria-current='location']").length).toBeGreaterThan(0);
    const draftPane = document.getElementById("workbench-pane-draft");
    const pressed = draftPane?.querySelectorAll("[aria-pressed='true']") ?? [];
    expect(pressed.length).toBeGreaterThan(0);
    session.dispose();
  });

  it("the Draft tab switches the mobile pane inside the live host", async () => {
    const { session } = renderHost();
    await flush();
    await userEvent.click(firstOf(screen.getAllByRole("tab", { name: "Draft" })));
    const mobileDraft = document.getElementById("workbench-pane-draft");
    expect(mobileDraft?.classList.contains("max-lg:flex")).toBe(true);
    session.dispose();
  });

  it("tabs expose real aria-controls wiring to their panes", async () => {
    const { session } = renderHost();
    await flush();
    const draftTab = firstOf(screen.getAllByRole("tab", { name: "Draft" }));
    expect(draftTab.getAttribute("aria-controls")).toBe("workbench-pane-draft");
    const pane = document.getElementById("workbench-pane-draft");
    expect(pane?.getAttribute("role")).toBe("tabpanel");
    expect(pane?.getAttribute("aria-labelledby")).toBe(draftTab.id);
    session.dispose();
  });

  it("the transcript is a polite live log", async () => {
    const { session } = renderHost();
    await flush();
    const log = screen.getAllByRole("log")[0];
    expect(log?.getAttribute("aria-live")).toBe("polite");
    session.dispose();
  });
});

describe("clarification flow through the live Session", () => {
  it("a streamed clarify chip dispatches answer_clarification with the user origin", async () => {
    const { session } = renderHost({ streamParts: CLARIFY_PARTS });
    const actSpy = vi.spyOn(session, "act");
    await waitFor(() => { expect(session.snapshot().microBlocks.length).toBe(1); });
    await flush();
    await userEvent.click(firstOf(await screen.findAllByRole("button", { name: "Saturday" })));
    const call = actSpy.mock.calls.find(([command]) => command.type === "answer_clarification");
    expect(call?.[0]).toMatchObject({ type: "answer_clarification", choiceId: "sat" });
    expect(call?.[1]).toEqual({ details: { source: "user" } });
    session.dispose();
  });

  it("the correct choice is accepted into the Session — revision advances and the chip stays until the server answers", async () => {
    const { session } = renderHost({ streamParts: CLARIFY_PARTS });
    const actSpy = vi.spyOn(session, "act");
    await waitFor(() => { expect(session.snapshot().microBlocks.length).toBe(1); });
    await flush();
    const before = session.snapshot().revision;
    await userEvent.click(firstOf(await screen.findAllByRole("button", { name: "Sunday" })));
    const accepted = actSpy.mock.results.find((result) => result.type === "return" && result.value.type === "accepted");
    expect(accepted?.type).toBe("return");
    expect(session.snapshot().revision).toBeGreaterThan(before);
    expect(session.snapshot().microBlocks.length).toBe(1);
    session.dispose();
  });
});

describe("composer path in the live host", () => {
  it("sending a message appends the visitor turn and forwards text into the Session stream", async () => {
    const { session, workbench } = renderHost();
    await flush();
    const input = firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" }));
    await userEvent.type(input, "half day in Uji{Enter}");
    await waitFor(() => { expect(workbench.sentMessages).toEqual(["half day in Uji"]); });
    expect(screen.getAllByText("half day in Uji").length).toBeGreaterThan(0);
    session.dispose();
  });

  it("the composer of a fresh unseeded host is immediately enabled", async () => {
    const { session } = renderHost({ unseeded: true });
    await flush();
    const input = firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" })) as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    session.dispose();
  });
});
