/**
 * ADR-0013 Agent Bridge guardrail: destructive or privacy-sensitive mutations
 * are user-gesture-only; agent-origin commands are observable and rejected.
 */

import type { CommandOrigin } from "./contract";

/** The destructive / privacy-sensitive actions the agent may never trigger. */
export const USER_GESTURE_ONLY_ACTIONS = ["save", "delete", "retainExif"] as const;
export type UserGestureOnlyAction = (typeof USER_GESTURE_ONLY_ACTIONS)[number];

/** The rejection reason used for any agent-origin destructive command. */
export const AGENT_GUARD_REASON = "user_gesture_required";

/** Whether an action name is user-gesture-only. */
export function isUserGestureOnlyAction(action: string): action is UserGestureOnlyAction {
  return (USER_GESTURE_ONLY_ACTIONS as readonly string[]).includes(action);
}

/** Whether this command type is user-gesture-only in the Session. */
export function isUserGestureOnlyCommand(commandType: string): boolean {
  return commandType === "save_route" || isUserGestureOnlyAction(commandType);
}

/** Whether `origin` is blocked from issuing `commandType`. */
export function isAgentBlocked(origin: CommandOrigin, commandType: string): boolean {
  return origin === "agent" && isUserGestureOnlyCommand(commandType);
}
