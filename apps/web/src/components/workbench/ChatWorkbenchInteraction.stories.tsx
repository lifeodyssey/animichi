/**
 * `ChatWorkbench` interaction stories — the inline micro-blocks, the
 * multi-pane selection sync, and the mobile-375 baseline. Zero-mock like
 * the state gallery: every verb is a `fn()` spy, a tiny state harness
 * plays the host, and every play assertion is viewport-independent (jsdom
 * never applies CSS visibility).
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ChatWorkbench, type ChatWorkbenchProps } from "./ChatWorkbench";
import { workbenchCopyFor, workbenchLocaleOf } from "./workbench-copy";
import { KEIHAN_UJI_STATION, UJI_BRIDGE, sessionViewOf } from "../../features/pilgrimage-stage/stories-fixtures";
import { baseArgs, firstOf, renderWithState } from "./stories-helpers";

const meta = {
  title: "Washi/Workbench/ChatWorkbench Interactions",
  component: ChatWorkbench,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ChatWorkbench>;

export default meta;
type Story = StoryObj<typeof meta>;

function clarifyMicroBlock() {
  return { kind: "ClarifyChoiceChips" as const, question: "Half day or full day?", choices: [{ id: "half", label: "Half day" }, { id: "full", label: "Full day" }] };
}

function transitStrip() {
  return { kind: "TransitWalkStrip" as const, transitMinutes: 12, walkMinutes: 9 };
}

function withClarify(): Partial<ChatWorkbenchProps> {
  return { view: sessionViewOf({ microBlocks: [clarifyMicroBlock()] }) };
}

function withTransit(): Partial<ChatWorkbenchProps> {
  return { view: sessionViewOf({ microBlocks: [transitStrip()] }) };
}

export const InlineMicroBlocks: Story = {
  args: baseArgs(withClarify()),
  render: renderWithState,
  play: async ({ canvasElement, args }) => {
    await userEvent.click(firstOf(within(canvasElement).getAllByRole("button", { name: "Half day" })));
    await expect(args.onSelectChoice).toHaveBeenCalledWith("half");
  },
};

export const InlineTransitStrip: Story = {
  args: baseArgs(withTransit()),
  render: renderWithState,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getAllByText(/12/u).length).toBeGreaterThan(0);
  },
};

export const SelectionSync: Story = {
  args: baseArgs({ selectedPointId: UJI_BRIDGE.id }),
  render: renderWithState,
  play: async ({ canvasElement, args }) => {
    await expect((await within(canvasElement).findAllByRole("button", { pressed: true })).length).toBeGreaterThan(0);
    const station = await within(canvasElement).findAllByRole("button", { name: new RegExp(KEIHAN_UJI_STATION.name, "u") });
    await userEvent.click(firstOf(station));
    await expect(args.onSelectPoint).toHaveBeenCalledWith(KEIHAN_UJI_STATION.id);
  },
};

/* The 375px pixel baseline: the conversation pane fills the viewport, the
 * transcript scrolls, and the composer sits bottom-anchored. The play is
 * viewport-independent: it proves the tab verb and the composer reach the
 * harness at any width — the pixel audit covers the layout itself. */
export const Mobile375: Story = {
  args: baseArgs(),
  globals: { viewport: { value: "375iphone" } },
  render: renderWithState,
  play: async ({ canvasElement, args, globals }) => {
    const copy = workbenchCopyFor(workbenchLocaleOf(globals));
    /* The composer proof comes first: once the draft tab is selected the
     * conversation pane is display:none in a real browser, so asserting the
     * enabled composer after the switch would contradict the layout. */
    const input = firstOf(within(canvasElement).getAllByRole("textbox", { name: copy.promptLabel }));
    await expect(input).toBeEnabled();
    await userEvent.click(await within(canvasElement).findByRole("tab", { name: copy.draftTab }));
    await expect(args.onPaneChange).toHaveBeenCalledWith("draft", expect.anything());
  },
};
