/**
 * The `@ui-sdk` Agent Bridge surface of the workbench (ADR-0013 Tier 3):
 * one custom primitive, `workbenchSessionHandle`, exposes the Session seam
 * the fox agent may reach — the synchronous command verbs (select, swap,
 * undo, answer, save, dismiss), the asynchronous message send, and the
 * read-only query seam (`pointCount`, `clusterOfPoint`, `swapCandidates`).
 *
 * Discipline: every verb receives the Session's real `DispatchResult` and
 * throws on rejection, so a guardrail-blocked `save_route` surfaces as a
 * failed bridge step (`ok: false` naming the reason) instead of a silent
 * success. The host injects every seam through options — the primitive
 * itself is transport-free and renders a visually-hidden handle at the
 * workbench root: it is agent-addressable chrome, not visitor chrome.
 */

import { createChange, definePrimitive, type PrimitiveContext } from "@ui-sdk/core";
import type { DispatchResult, ItineraryCommand, ItineraryQueryResult, ItinerarySession } from "../../features/itinerary-session/contract";

type SessionQuery = ItinerarySession["query"];

/** One curated Point the agent may address, in stop order. */
export interface AgentVisiblePoint {
  readonly id: string;
  readonly name: string;
}

/** The Session seam the host wires into the bridge primitive. */
export interface WorkbenchBridgeOptions {
  readonly dispatchCommand: (command: ItineraryCommand) => DispatchResult;
  readonly sendMessage: (text: string) => Promise<DispatchResult>;
  readonly runQuery: ItinerarySession["query"];
  readonly onValueChange?: (pointId: string | null, details: unknown) => void;
  readonly points: readonly AgentVisiblePoint[];
  readonly stage: string;
}

function bridgeInitialState(options: WorkbenchBridgeOptions) {
  return { value: null as string | null, stage: options.stage };
}

function bridgeSyncedState(options: WorkbenchBridgeOptions) {
  return { stage: options.stage };
}

type BridgeState = ReturnType<typeof bridgeInitialState>;
type BridgeContext = PrimitiveContext<WorkbenchBridgeOptions, BridgeState, string>;
type BridgeChange = (key: "value", value: string | null, details: { reason: string }) => boolean;

/* A rejected DispatchResult is a failed step: throwing carries the reason
 * into the bridge outcome so `act` reports `ok: false` with the guardrail
 * or validation reason, never a silent success. */
function enforceAccepted(result: DispatchResult): void {
  if (result.type === "rejected") throw new Error(result.reason);
}

function commandVerbs(dispatch: (command: ItineraryCommand) => DispatchResult) {
  const run = (command: ItineraryCommand): void => { enforceAccepted(dispatch(command)); };
  return {
    swapPoint: (groupId: string, replacementPointId: string): void => { run({ type: "swap_anchor", groupId, replacementPointId }); },
    undoLast: (): void => { run({ type: "undo" }); },
    answerClarification: (choiceId: string): void => { run({ type: "answer_clarification", choiceId }); },
    dismissError: (): void => { run({ type: "dismiss_error" }); },
    saveItinerary: (title?: string): void => { run({ type: "save_route", title: title ?? "" }); },
  };
}

/* Blank input is a refusal with the same failure semantics as every other
 * rejection: the bridge only propagates failures through thrown errors, so
 * this verb throws instead of returning false — a silent `true` would lie
 * to the agent and an unpropagated `false` is invisible to it. */
function sendVerb(sendMessage: (text: string) => Promise<DispatchResult>) {
  return async (text: string): Promise<boolean> => {
    if (text.trim() === "") throw new Error("message_required");
    const result = await sendMessage(text);
    enforceAccepted(result);
    return true;
  };
}

function queryVerbs(runQuery: SessionQuery) {
  return {
    pointCount: (): number => runQuery({ type: "total_point_count" }).count,
    clusterOfPoint: (pointId: string): unknown => queryResultOf(runQuery({ type: "cluster_of_point", pointId })),
    swapCandidates: (groupId: string): unknown => queryResultOf(runQuery({ type: "swap_candidates", groupId })),
  };
}

function queryResultOf(result: ItineraryQueryResult): unknown {
  if (result.type === "cluster") return { found: true, groupId: result.cluster.groupId, anchorPointId: result.cluster.anchorPoint.id };
  if (result.type === "candidates") return { found: true, pointIds: result.candidates.map((point) => point.id) };
  return { found: false };
}

function buildBridgeApi(context: BridgeContext) {
  const options = context.options();
  const change = createChange(context) as BridgeChange;
  const selectPoint = (pointId: string): boolean => change("value", pointId, { reason: "imperative" });
  const points = () => options.points.map((point) => ({ value: point.id, label: point.name }));
  return { ...commandVerbs(options.dispatchCommand), sendMessage: sendVerb(options.sendMessage), ...queryVerbs(options.runQuery), selectPoint, points };
}

/** The custom bridge primitive, one per workbench. */
export const workbenchSessionHandle = definePrimitive({
  name: "workbench-session-handle",
  options: {
    dispatchCommand: "callback",
    sendMessage: "callback",
    runQuery: "callback",
    onValueChange: "callback",
    points: "value",
    stage: "string",
  },
  controlled: ["value"],
  state: bridgeInitialState,
  sync: bridgeSyncedState,
  api: buildBridgeApi,
  slots: (slot) => ({
    root: slot({
      attrs: () => ({ role: "group" }),
    }),
  }),
  agent: {
    actions: [
      "selectPoint", "swapPoint", "undoLast", "answerClarification", "sendMessage",
      "saveItinerary", "dismissError", "pointCount", "clusterOfPoint", "swapCandidates",
    ],
    items: (api) => api.points(),
  },
});

export type WorkbenchSessionHandlePrimitive = typeof workbenchSessionHandle;
