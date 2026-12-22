/**
 * `bridge-module` — the agent-facing half of the workbench host, statically
 * composed into `AgentBridgeHost`. Everything here is chrome the fox AGENT
 * reaches, not the visitor: the `createAgent` instance, the custom
 * `workbenchSessionHandle` primitive, and the hidden handle element. It
 * ships inside the `/chat` entry deliberately: the bridge mounts on every
 * workbench visit, so a dynamic-import boundary only added a waterfall for
 * bytes the visitor always downloads — inside the entry its cost is
 * measured by the chat chunk budget instead of hiding behind it.
 */

import { useEffect, useMemo, type ReactNode } from "react";
import { createAgent } from "@ui-sdk/react/agent";
import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import type { CommandOrigin, ItineraryCommand, ItinerarySession, ItinerarySessionView } from "../../features/itinerary-session/contract";
import type { WorkbenchCopy } from "./workbench-copy";
import { workbenchSessionHandle } from "./agent-surface";

export type WorkbenchAgentBridge = ReturnType<typeof createAgent>;

export type BridgeModuleProps = Readonly<{
  session: ItinerarySession;
  copy: WorkbenchCopy;
  view: ItinerarySessionView;
  onSelectPoint: (pointId: string | null) => void;
  onBridgeReady?: (bridge: WorkbenchAgentBridge) => void;
}>;

/* Every command crossing the bridge channel is agent-origin by construction:
 * visitor commands never pass through here — they enter through the
 * workbench callbacks with an explicit user origin instead. */
function agentOrigin(): CommandOrigin {
  return { details: { source: "agent" } };
}

function agentPointsOf(view: ItinerarySessionView) {
  return view.clusters.map((cluster) => ({ id: cluster.anchorPoint.id, name: cluster.anchorPoint.name }));
}

function bridgeOptions(session: ItinerarySession, view: ItinerarySessionView, onSelectPoint: (pointId: string | null) => void) {
  return {
    dispatchCommand: (command: ItineraryCommand) => session.act(command, agentOrigin()),
    sendMessage: (text: string) => session.sendMessage(text, agentOrigin()),
    runQuery: session.query.bind(session),
    onValueChange: (pointId: string | null) => { onSelectPoint(pointId); },
    points: agentPointsOf(view),
    stage: view.stage,
  };
}

function BridgeHandle({ session, copy, onSelectPoint, view }: BridgeModuleProps) {
  const handle = usePrimitive(workbenchSessionHandle, bridgeOptions(session, view, onSelectPoint));
  return usePart(handle, "root", {}, { "aria-label": copy.bridgeLabel, className: "sr-only" }, "div") as ReactNode;
}

function useBridgeInstance(onBridgeReady: BridgeModuleProps["onBridgeReady"]): void {
  const bridge = useMemo(() => createAgent(), []);
  useEffect(() => { onBridgeReady?.(bridge); }, [bridge, onBridgeReady]);
}

/** The agent bridge composition: agent instance plus the hidden handle. */
export default function BridgeModule(props: BridgeModuleProps) {
  useBridgeInstance(props.onBridgeReady);
  return <BridgeHandle {...props} />;
}
