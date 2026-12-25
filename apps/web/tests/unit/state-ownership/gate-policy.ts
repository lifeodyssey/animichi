/**
 * The state-ownership gate's policy: the standing exemptions and allowlists
 * that `checker.ts` enforces. The checker owns how a rule is applied; this
 * module owns which edges, boundaries, packages and files the rules name.
 */

/**
 * Cross-feature runtime edges that predate this gate. FE-T4 retired the whole
 * #842 shared-map family (the legacy chat maps and `bubble-map` left with the
 * 3rd-gen surface; the v4 `PointMapCanvas` mounts the shared maplibre adapter
 * through `platform/`, inside the layering), so the list is empty — kept as
 * the named seam because the whole-tree gate reads it.
 */
export const MAP_PRIMITIVE_EDGES: readonly string[] = [];

/**
 * The independent auth feature's public UI boundary (`features/auth/ui`).
 * The magic-link login wall is shared by Landing and every chat/BYOK/error
 * surface (web structure spec: `components/auth/*` → `features/auth/ui/*`),
 * so any feature may import it; it remains a leaf feature — the generic
 * cross-feature rule still rejects auth importing another feature's internals.
 * `TurnstileGate` is deliberately not here: it stays chat-owned.
 */
export const SHARED_UI_FEATURE = "features/auth/ui";

export const RUNTIME_PACKAGE_IMPORTS = ["@orpc/client", "@orpc/openapi-client"];

/**
 * The only files allowed to touch `localStorage`/`sessionStorage`. Everything
 * is a named, typed, feature-owned adapter (under `lib/` or inside
 * `features/`) except `components/theme-bootstrap.ts`, which emits a
 * self-contained inline script for the document head that must run before any
 * module loads — its `localStorage` reference lives inside the emitted script
 * string.
 */
export const STORAGE_ADAPTERS: readonly string[] = [
  "lib/byok/byok-storage.ts",
  "lib/auth/save-failure-notice.ts",
  "lib/auth/dev-mock-auth-storage.ts",
  "lib/dev-mock-session-storage.ts",
  "features/chat/save/deferred-save.ts",
  "features/config/lib/theme-storage.ts",
  "lib/i18n/locale-storage.ts",
  "lib/guest-token-storage.ts",
  "lib/draft-lanes/draft-lane-storage.ts",
  "lib/turnstile/pass-warrant.ts",
  "lib/walk/walk-snapshot-storage.ts",
  "lib/welcome-storage.ts",
  "components/theme-bootstrap.ts",
];
