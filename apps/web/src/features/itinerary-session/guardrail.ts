/**
 * ADR-0013 Agent Bridge guardrail: destructive or privacy-sensitive mutations
 * are user-gesture-only; agent-origin commands are observable and rejected.
 * Origins arrive as bare strings or as host/agent-bridge envelope objects
 * (`{ source }`, `{ details: { source } }`), so the check is fail-closed: only
 * an explicitly verified `"user"` source may issue a user-gesture-only action.
 */

/** The destructive / privacy-sensitive actions the agent may never trigger. */
export const USER_GESTURE_ONLY_ACTIONS = ["save", "delete", "retainExif"] as const;
export type UserGestureOnlyAction = (typeof USER_GESTURE_ONLY_ACTIONS)[number];

/** The rejection reason used for any agent-origin destructive command. */
export const AGENT_GUARD_REASON = "user_gesture_required";

export type CommandOriginSource = "user" | "agent" | "host" | "unknown";

/** Whether an action name is user-gesture-only. */
export function isUserGestureOnlyAction(action: string): action is UserGestureOnlyAction {
  return (USER_GESTURE_ONLY_ACTIONS as readonly string[]).includes(action);
}

/* Snake_case and camelCase spellings of the same user-gesture-only intents
 * are both blocked: the guardrail cannot depend on which casing a future
 * command vocabulary or a crafted payload happens to carry. */
const USER_GESTURE_ONLY_COMMANDS: readonly string[] = [
  "save_route", "saveRoute", "save_itinerary", "saveItinerary", "delete_saved_route",
  "deleteSavedRoute", "retain_exif", "save", "delete", "retainExif",
];

/** Whether this command type is user-gesture-only in the Session. */
export function isUserGestureOnlyCommand(commandType: string): boolean {
  return USER_GESTURE_ONLY_COMMANDS.includes(commandType) || isUserGestureOnlyAction(commandType);
}

/** Parse an origin string/envelope fail-closed; conflicting or absent sources are unknown. */
export function parseOriginSource(origin: unknown): CommandOriginSource {
  if (typeof origin === "string") return normalizeSource(origin);
  const sources = objectSources(origin);
  if (sources.length === 0) return "unknown";
  const first = normalizeSource(sources[0]);
  return sources.every((value) => normalizeSource(value) === first) ? first : "unknown";
}

/** Whether `origin` is blocked from issuing `commandType`. */
export function isAgentBlocked(origin: unknown, commandType: string): boolean {
  if (!isUserGestureOnlyCommand(commandType)) return false;
  return parseOriginSource(origin) !== "user";
}

function normalizeSource(value: unknown): CommandOriginSource {
  return value === "user" || value === "agent" || value === "host" ? value : "unknown";
}

function objectSources(origin: unknown): unknown[] {
  const record = recordOf(origin);
  if (record === undefined) return [];
  const sources: unknown[] = [];
  if ("source" in record) sources.push(record.source);
  const detail = recordOf(record.details);
  if (detail !== undefined && "source" in detail) sources.push(detail.source);
  return sources;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined;
}
