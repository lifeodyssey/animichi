/**
 * Deferred-auth feature barrel — the save-triggered magic-link drawer and
 * its pure validation/state-machine helpers. Transport-free by contract:
 * consumers wire `onSendMagicLink` / `onClaimGuestDraft` at the app seam.
 */

export { DeferredAuthDrawer } from "./DeferredAuthDrawer";
export type { DeferredAuthDrawerProps } from "./DeferredAuthDrawer";
export { validateEmail } from "./lib/email";
export type { EmailErrorKey, EmailVerdict } from "./lib/email";
export { DEFAULT_DEFERRED_AUTH_LABELS, deferredAuthLabels } from "./lib/labels";
export type { DeferredAuthLabels } from "./lib/labels";
export { IDLE_SEND_PHASE, NO_CLAIM_PHASE, claimReducer, isSendBusy, sendReducer } from "./lib/auth-drawer-reducer";
export type { ClaimEvent, ClaimPhase, SendEvent, SendPhase } from "./lib/auth-drawer-reducer";
