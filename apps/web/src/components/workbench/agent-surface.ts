/**
 * The `@ui-sdk` Agent Bridge surface of the workbench (ADR-0013 Tier 3):
 * one custom primitive, `workbenchSessionHandle`, exposes the Session
 * command verbs the fox agent may reach — selecting a Point, swapping an
 * anchor, undoing, answering a clarification, sending a message, and asking
 * for a save. Every command fires `onCommandChange` through ui-sdk's
 * `createChange`, so the change details carry the input source: a step the
 * agent runs through the bridge reports `details.source === "agent"`, and
 * the host dispatches the command into the Session with that origin — where
 * the fail-closed guardrail rejects `save_route` for anything but an
 * explicit user gesture (ADR-0013).
 *
 * The primitive renders a visually-hidden handle at the workbench root: it
 * is agent-addressable chrome, not a control a visitor operates.
 */

import { createChange, definePrimitive, type PrimitiveContext } from "@ui-sdk/core";
import type { ItineraryCommand } from "../../features/itinerary-session/contract";

/** One curated Point the agent may address, in stop order. */
export interface AgentVisiblePoint {
  readonly id: string;
  readonly name: string;
}

/* `points` and `stage` are required so the agent snapshot always carries
 * the live Session truth — an optional fallback would either render stale
 * or tempt a caller into omitting them. */
export interface WorkbenchBridgeOptions {
  readonly onCommandChange?: (command: ItineraryCommand, details: unknown) => void;
  readonly onValueChange?: (pointId: string | null, details: unknown) => void;
  readonly points: readonly AgentVisiblePoint[];
  readonly stage: string;
}

function bridgeInitialState(options: WorkbenchBridgeOptions) {
  return { command: null as ItineraryCommand | null, value: null as string | null, stage: options.stage };
}

function bridgeSyncedState(options: WorkbenchBridgeOptions) {
  return { stage: options.stage };
}

type BridgeState = ReturnType<typeof bridgeInitialState>;
type BridgeContext = PrimitiveContext<WorkbenchBridgeOptions, BridgeState, string>;
type BridgeChange = (key: "command" | "value", value: ItineraryCommand | string | null, details: { reason: string }) => boolean;

function commandEmitter(change: BridgeChange) {
  return (command: ItineraryCommand): void => {
    change("command", command, { reason: "imperative" });
  };
}

function bridgeSwapVerbs(emit: (command: ItineraryCommand) => void) {
  return {
    swapPoint: (groupId: string, replacementPointId: string): void => {
      emit({ type: "swap_anchor", groupId, replacementPointId });
    },
    undoLast: (): void => {
      emit({ type: "undo" });
    },
  };
}

function answerClarifyVerb(emit: (command: ItineraryCommand) => void) {
  return (choiceId: string): void => {
    emit({ type: "answer_clarification", choiceId });
  };
}

function saveVerbs(emit: (command: ItineraryCommand) => void) {
  return {
    dismissError: (): void => {
      emit({ type: "dismiss_error" });
    },
    saveItinerary: (title?: string): void => {
      emit({ type: "save_route", title: title ?? "" });
    },
  };
}

function bridgeReadVerbs(change: BridgeChange, context: BridgeContext) {
  const selectPoint = (pointId: string): boolean => change("value", pointId, { reason: "imperative" });
  const sendMessage = (text: string): boolean => text.trim() !== "";
  const points = () => context.options().points.map((point) => ({ value: point.id, label: point.name }));
  return { selectPoint, sendMessage, points };
}

function buildBridgeApi(context: BridgeContext) {
  const change = createChange(context) as BridgeChange;
  const emit = commandEmitter(change);
  return { ...bridgeSwapVerbs(emit), answerClarification: answerClarifyVerb(emit), ...saveVerbs(emit), ...bridgeReadVerbs(change, context) };
}

/** The custom bridge primitive, one per workbench. */
export const workbenchSessionHandle = definePrimitive({
  name: "workbench-session-handle",
  options: {
    onCommandChange: "callback",
    onValueChange: "callback",
    points: "value",
    stage: "string",
  },
  controlled: ["value", "command"],
  state: bridgeInitialState,
  sync: bridgeSyncedState,
  api: buildBridgeApi,
  slots: (slot) => ({
    root: slot({
      attrs: () => ({ role: "group" }),
    }),
  }),
  agent: {
    actions: ["selectPoint", "swapPoint", "undoLast", "answerClarification", "sendMessage", "saveItinerary", "dismissError"],
    items: (api) => api.points(),
  },
});

export type WorkbenchSessionHandlePrimitive = typeof workbenchSessionHandle;
