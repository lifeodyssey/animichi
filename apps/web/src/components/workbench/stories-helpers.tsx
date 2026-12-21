/**
 * Shared story harness for the `ChatWorkbench` story files: the spy verbs,
 * the base args, the fixed-height renderers and the stateful host harness.
 * Lives OUTSIDE the .stories modules so Storybook's indexer never mistakes
 * a helper export for a story.
 */

import { fn } from "storybook/test";
import { useState } from "react";
import type { ChatWorkbenchProps, WorkbenchPane } from "./ChatWorkbench";
import { ChatWorkbench } from "./ChatWorkbench";
import { workbenchCopyFor, workbenchLocaleOf } from "./workbench-copy";
import { showcaseMessages, showcaseView } from "./stories-fixtures";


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
