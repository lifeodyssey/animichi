/**
 * `ChatWorkbench` stories — zero-mock: the immutable session view is a
 * fixture and every verb is a `fn()` spy, while a tiny state harness plays
 * the host for the interactive selection/pane sync. The gallery covers the
 * 8 states (rest / hover / active / focus / disabled / loading / error /
 * empty) plus the drawer and the guidance strip, on the fixed-height
 * canvas the pixel baselines are taken from. Every play assertion is
 * viewport-independent: jsdom never applies CSS visibility, so anything
 * gated on the real viewport would be a false test.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, within } from "storybook/test";
import { useState } from "react";
import { ChatWorkbench, type ChatWorkbenchProps, type WorkbenchPane } from "./ChatWorkbench";
import { FoxGuidance } from "./FoxGuidance";
import { DeferredAuthDrawer } from "../../features/deferred-auth/DeferredAuthDrawer";
import { workbenchCopyFor, workbenchLocaleOf, deferredAuthLabelsFor } from "./workbench-copy";
import { sessionViewOf } from "../../features/pilgrimage-stage/stories-fixtures";
import { showcaseMessages, showcaseView } from "./stories-fixtures";

const meta = {
  title: "Washi/Workbench/ChatWorkbench",
  component: ChatWorkbench,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ChatWorkbench>;

export default meta;
type Story = StoryObj<typeof meta>;

export function spyVerbs(): Pick<ChatWorkbenchProps, "onPaneChange" | "onCommand" | "onSendMessage" | "onAttachScreenshots" | "onSelectPoint" | "onSelectChoice"> {
  return { onPaneChange: fn(), onCommand: fn(), onSendMessage: fn(), onAttachScreenshots: fn(), onSelectPoint: fn(), onSelectChoice: fn() };
}

export function baseArgs(overrides?: Partial<ChatWorkbenchProps>): ChatWorkbenchProps {
  const fixture = {
    copy: workbenchCopyFor("en"), view: showcaseView(), guidance: "guidanceDraftReady" as const, activePane: "conversation" as const,
    messages: showcaseMessages(),
  };
  return { ...fixture, ...spyVerbs(), ...overrides };
}

export function renderWorkbench(args: ChatWorkbenchProps, context: { globals: unknown }) {
  const copy = workbenchCopyFor(workbenchLocaleOf(context.globals));
  return <div className="h-[720px]"><ChatWorkbench {...args} copy={copy} /></div>;
}

export function StatefulHarness({ args, globals }: Readonly<{ args: ChatWorkbenchProps; globals: unknown }>) {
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

export function renderWithState(args: ChatWorkbenchProps, context: { globals: unknown }) {
  return <StatefulHarness args={args} globals={context.globals} />;
}

export function firstOf(nodes: HTMLElement[]): HTMLElement {
  const first = nodes[0];
  if (first === undefined) throw new Error("expected at least one element");
  return first;
}

export const Rest: Story = {
  args: baseArgs(),
  render: renderWorkbench,
  play: async ({ canvasElement }) => {
    await expect((await within(canvasElement).findAllByRole("tabpanel")).length).toBe(3);
    await within(canvasElement).findAllByRole("log");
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
    for (const button of within(canvasElement).getAllByRole("button", { name: copy.sendLabel })) {
      await expect(button).toBeDisabled();
    }
  },
};

export const Loading: Story = {
  args: baseArgs({ view: sessionViewOf({ stage: "recognizing", clusters: [], turnActive: true }), messages: [], guidance: "guidanceRecognizing", busy: true }),
  render: renderWorkbench,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getAllByRole("status").length).toBeGreaterThan(0);
  },
};

export const ErrorState: Story = {
  args: baseArgs({ view: sessionViewOf({ error: "upstream_unavailable" }), guidance: "guidanceError" }),
  render: renderWorkbench,
  play: async ({ canvasElement, globals }) => {
    const copy = workbenchCopyFor(workbenchLocaleOf(globals));
    await expect((await within(canvasElement).findAllByText(copy.guidanceError)).length).toBeGreaterThan(0);
  },
};

export const Empty: Story = {
  args: baseArgs({ view: sessionViewOf({ clusters: [], stage: "idle" }), messages: [], guidance: "guidanceIdle" }),
  render: renderWorkbench,
  play: async ({ canvasElement, globals }) => {
    const copy = workbenchCopyFor(workbenchLocaleOf(globals));
    await expect(within(canvasElement).getAllByText(copy.emptyConversationTitle).length).toBeGreaterThan(0);
    const input = firstOf(within(canvasElement).getAllByRole("textbox", { name: copy.promptLabel }));
    await expect(input).toBeEnabled();
  },
};

function drawerOverlay(args: ChatWorkbenchProps, context: { globals: unknown }) {
  const locale = workbenchLocaleOf(context.globals);
  return (
    <div className="h-[720px]">
      {renderWorkbench(args, context)}
      <DeferredAuthDrawer open onOpenChange={fn()} routeTitle="宇治の巡礼" authStatus={{ status: "signed_out" }} labels={deferredAuthLabelsFor(locale)} onSendMagicLink={() => Promise.resolve()} onClaimGuestDraft={() => Promise.resolve()} />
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
