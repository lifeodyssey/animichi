/** Public seam of the headless itinerary-session deep module. */

export { createItinerarySession, type ItinerarySessionDeps } from "./session";
export { useItinerarySession } from "./use-itinerary-session";
export { bangumiHueFor } from "./bangumi-hue";
export { MICRO_BLOCK_FALLBACK_TEXT, parseMicroBlock, type MicroBlockParse } from "./micro-blocks";
export { enqueueOfflineCheckIn, replayCheckInOutbox, type OutboxPorts } from "./outbox";
export { curateClusters, colocatePoints } from "./curation";
export {
  AGENT_GUARD_REASON,
  USER_GESTURE_ONLY_ACTIONS,
  isAgentBlocked,
  isUserGestureOnlyAction,
  isUserGestureOnlyCommand,
  type UserGestureOnlyAction,
} from "./guardrail";
export {
  COLOCATION_RADIUS_METERS,
  CURATED_STOP_LIMIT,
  MAX_ITINERARY_POINTS,
  MAX_SWAP_CANDIDATES,
  UNDO_WINDOW_MS,
} from "@animichi/contract";
export type {
  CommandOrigin,
  DispatchResult,
  ItineraryCommand,
  ItineraryQuery,
  ItineraryQueryResult,
  ItinerarySession,
  ItinerarySessionView,
  PointClusterView,
  SessionSubscriber,
  StageSeed,
  MicroBlock,
  SessionStreamErrorCode,
} from "./contract";
