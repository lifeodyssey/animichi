/**
 * `ChatWorkbench` stories — zero-mock: the immutable session view is a
 * fixture and every verb is a `fn()` spy, while a tiny state harness plays
 * the host for the interactive selection/pane sync. The gallery covers all
 * 8 states (rest / hover / active / focus / disabled / loading / error /
 * empty), inline Tier-2 micro-blocks, the open `DeferredAuthDrawer`, and
 * the multi-pane selection sync, on the fixed-height canvas the pixel
 * baselines are taken from.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { useState } from "react";
import { ChatWorkbench, type ChatWorkbenchProps, type WorkbenchPane } from "./ChatWorkbench";
import { FoxGuidance } from "./FoxGuidance";
import { DeferredAuthDrawer } from "../../features/deferred-auth/DeferredAuthDrawer";
import { workbenchCopyFor, workbenchLocaleOf } from "./workbench-copy";
import { KEIHAN_UJI_STATION, UJI_BRIDGE, sessionViewOf } from "../../features/pilgrimage-stage/stories-fixtures";

const meta = {
  title: "Washi/Workbench/ChatWorkbench",
  component: ChatWorkbench,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ChatWorkbench>;

export default meta;
type Story = StoryObj<typeof meta>;

function spyVerbs(): Pick<ChatWorkbenchProps, "onPaneChange" | "onCommand" | "onSendMessage" | "onAttachScreenshots" | "onSelectPoint" | "onSelectChoice"> {
  return { onPaneChange: fn(), onCommand: fn(), onSendMessage: fn(), onAttachScreenshots: fn(), onSelectPoint: fn(), onSelectChoice: fn() };
}

function baseArgs(overrides?: Partial<ChatWorkbenchProps>): ChatWorkbenchProps {
  const fixture = {
    copy: workbenchCopyFor("en"), view: sessionViewOf(), guidance: "guidanceDraftReady" as const, activePane: "conversation" as const,
    messages: [{ id: "t-1", role: "user" as const, text: "Uji half day, please" }],
  };
  return { ...fixture, ...spyVerbs(), ...overrides };
}

function renderWorkbench(args: ChatWorkbenchProps, context: { globals: unknown }) {
  const copy = workbenchCopyFor(workbenchLocaleOf(context.globals));
  return <div className="h-[720px]"><ChatWorkbench {...args} copy={copy} /></div>;
}

function StatefulHarness({ args, globals }: Readonly<{ args: ChatWorkbenchProps; globals: unknown }>) {
  const [pane, setPane] = useState<WorkbenchPane>(args.activePane);
  const [selected, setSelected] = useState<string | undefined>(args.selectedPointId);
  const copy = workbenchCopyFor(workbenchLocaleOf(globals));
  const verbs = harnessVerbs(args, setPane, setSelected);
  return <div className="h-[720px]"><ChatWorkbench {...args} copy={copy} activePane={pane} selectedPointId={selected} {...verbs} /></div>;
}

function harnessVerbs(args: ChatWorkbenchProps, setPane: (pane: WorkbenchPane) => void, setSelected: (pointId: string) => void) {
  return {
    onPaneChange: (next: WorkbenchPane, source: unknown) => { setPane(next); args.onPaneChange(next, source); },
    onSelectPoint: (pointId: string) => { setSelected(pointId); args.onSelectPoint?.(pointId); },
  };
}

function renderWithState(args: ChatWorkbenchProps, context: { globals: unknown }) {
  return <StatefulHarness args={args} globals={context.globals} />;
}

function clarifyMicroBlock() {
  return { kind: "ClarifyChoiceChips" as const, question: "Half day or full day?", choices: [{ id: "half", label: "Half day" }, { id: "full", label: "Full day" }] };
}

function firstOf(nodes: HTMLElement[]): HTMLElement {
  const first = nodes[0];
  if (first === undefined) throw new Error("expected at least one element");
  return first;
}

export const Rest: Story = {
  args: baseArgs(),
  render: renderWorkbench,
  play: async ({ canvasElement }) => {
    await expect((await within(canvasElement).findAllByRole("region")).length).toBeGreaterThanOrEqual(3);
    /* The tab switcher is mobile-only chrome: below lg it replaces the pane
     * row, so the assertion follows the real viewport instead of a guess. */
    if (window.matchMedia("(width < 64rem)").matches) {
      await within(canvasElement).findByRole("tablist");
    }
  },
};

export const Hover: Story = {
  args: baseArgs(),
  render: (args, context) => <div className="ui-force-hover h-[720px]">{renderWorkbench(args, context)}</div>,
};

export const Active: Story = {
  args: baseArgs(),
  render: (args, context) => <div className="ui-force-pressed h-[720px]">{renderWorkbench(args, context)}</div>,
};

export const Focus: Story = {
  args: baseArgs(),
  render: (args, context) => <div className="ui-force-focus h-[720px]">{renderWorkbench(args, context)}</div>,
};

export const Disabled: Story = {
  args: baseArgs({ busy: true }),
  render: renderWorkbench,
  play: async ({ canvasElement, globals }) => {
    const copy = workbenchCopyFor(workbenchLocaleOf(globals));
    await expect(within(canvasElement).getAllByRole("button", { name: copy.sendLabel }).length).toBeGreaterThan(0);
  },
};

export const Loading: Story = {
  args: baseArgs({ view: sessionViewOf({ stage: "recognizing", clusters: [] }), messages: [], guidance: "guidanceRecognizing", busy: true }),
  render: renderWorkbench,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getAllByRole("status").length).toBeGreaterThan(0);
  },
};

export const ErrorState: Story = {
  args: baseArgs({ view: sessionViewOf({ error: "upstream_unavailable" }), guidance: "guidanceError" }),
  render: renderWorkbench,
  play: async ({ canvasElement }) => {
    await expect((await within(canvasElement).findAllByRole("alert")).length).toBeGreaterThan(0);
  },
};

export const Empty: Story = {
  args: baseArgs({ view: sessionViewOf({ clusters: [], stage: "settled" }), messages: [], guidance: "guidanceIdle" }),
  render: renderWorkbench,
  play: async ({ canvasElement, globals }) => {
    const copy = workbenchCopyFor(workbenchLocaleOf(globals));
    await expect(within(canvasElement).getAllByText(copy.emptyConversationTitle).length).toBeGreaterThan(0);
  },
};

export const InlineMicroBlocks: Story = {
  args: baseArgs({ view: sessionViewOf({ microBlocks: [clarifyMicroBlock()] }) }),
  render: renderWithState,
  play: async ({ canvasElement, args }) => {
    await userEvent.click(firstOf(within(canvasElement).getAllByRole("button", { name: "Half day" })));
    await expect(args.onSelectChoice).toHaveBeenCalledWith("half");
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

function drawerOverlay(args: ChatWorkbenchProps, context: { globals: unknown }) {
  return (
    <div className="h-[720px]">
      {renderWorkbench(args, context)}
      <DeferredAuthDrawer open onOpenChange={fn()} routeTitle="宇治の巡礼" authStatus={{ status: "signed_out" }} onSendMagicLink={() => Promise.resolve()} onClaimGuestDraft={() => Promise.resolve()} />
    </div>
  );
}

export const DrawerOpen: Story = {
  args: baseArgs(),
  render: drawerOverlay,
  play: async () => {
    await expect(within(document.body).getByRole("dialog")).toBeVisible();
  },
};

function guidanceRow(copy: ReturnType<typeof workbenchCopyFor>, guidance: Parameters<typeof FoxGuidance>[0]["guidance"]) {
  return <FoxGuidance key={guidance} guidance={guidance} copy={copy} />;
}

export const GuidanceStrip: Story = {
  args: baseArgs(),
  render: (_args, context) => {
    const copy = workbenchCopyFor(workbenchLocaleOf(context.globals));
    const keys = ["guidanceIdle", "guidanceRecognizing", "guidanceDraftReady", "guidanceError"] as const;
    return <div className="flex flex-col divide-y divide-separator">{keys.map((key) => guidanceRow(copy, key))}</div>;
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getAllByRole("status").length).toBe(4);
  },
};

export const Mobile375: Story = {
  args: baseArgs(),
  parameters: { viewport: { value: "375iphone", isRotated: false } },
  render: renderWithState,
  play: async ({ canvasElement, args, globals }) => {
    const copy = workbenchCopyFor(workbenchLocaleOf(globals));
    const narrow = window.matchMedia("(width < 64rem)").matches;
    if (!narrow) return;
    await userEvent.click(await within(canvasElement).findByRole("tab", { name: copy.draftTab }));
    await expect(args.onPaneChange).toHaveBeenCalledWith("draft", expect.anything());
  },
};
