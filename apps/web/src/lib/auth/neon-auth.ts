import { currentRuntimeConfig } from "../runtime-config/provider";
import { MOCK_MODE_ENABLED } from "./mock-mode-flag";
import { signedOutSession } from "./signed-out-session";

export { authErrorMessage } from "./auth-error";

/**
 * The app's Neon Auth port, bound to a different source per environment.
 *
 * Auth is a browser concern here: every consumer is a React hook or an event
 * handler, and a Worker has no cookie jar to read a session from. The browser
 * binds to `./neon-auth-client` (the official SDK); SSR binds to
 * `./signed-out-session`. The split is not stylistic — `@neondatabase/auth`
 * mints a BroadcastChannel tab id with `crypto.randomUUID()` at module scope,
 * and workerd evaluates every module top level outside an I/O context, so the
 * SDK reaching the server graph at all makes the Worker answer 500 to every
 * request, static assets included.
 */
export type MagicLinkResult = "sent" | "not_configured" | { readonly error: string };

export interface MagicLinkRequest {
  email: string;
  callbackURL: string;
}

export type AuthTokenResult =
  | { readonly token: string }
  | { readonly error: { readonly message: string } };

/** What this app needs from Neon Auth, in the shape both bindings implement. */
export interface AuthSessionSource {
  sendMagicLink(request: MagicLinkRequest): Promise<MagicLinkResult>;
  redeemAuthToken(): Promise<AuthTokenResult>;
  fetchAuthToken(): Promise<string | undefined>;
  /** Best-effort session invalidation: resolves false when the request
   * failed, so the caller can decide whether the reload still happens. */
  signOut(): Promise<boolean>;
}

export function isNeonAuthConfigured(): boolean {
  return currentRuntimeConfig().neonAuthBaseUrl !== undefined;
}

let source: Promise<AuthSessionSource> | undefined;

/**
 * `import.meta.env.SSR` is a build-time constant, so the SSR build folds this to
 * the signed-out branch and Rollup drops the `./neon-auth-client` import as dead
 * code — the SDK is absent from the server graph rather than merely unreached.
 */
export async function loadDevMockAuthSource(): Promise<AuthSessionSource> {
  const mock = await import("../../mocks/auth-source");
  return mock.mockAuthSource;
}

function loadSource(): Promise<AuthSessionSource> {
  if (import.meta.env.SSR) return Promise.resolve(signedOutSession);
  if (MOCK_MODE_ENABLED) return loadDevMockAuthSource();
  return import("./neon-auth-client");
}

/* An unconfigured deployment answers every auth verb negatively without the
 * SDK: no `neonAuthBaseUrl` means no session can ever exist, and importing
 * `./neon-auth-client` (75 KB of better-auth machinery) to learn that would
 * tax every anonymous visit. The return values mirror `neon-auth-client`'s
 * own unconfigured verdicts exactly — sign-out included, which the client
 * answers true (there is no auth base to sign out of). The object is shared
 * and never cached in `source`, so a test that configures the base URL
 * afterwards still loads the real client. */
const unconfiguredBrowserSession: AuthSessionSource = {
  sendMagicLink: () => Promise.resolve("not_configured"),
  redeemAuthToken: () => Promise.resolve({ error: { message: "" } }),
  fetchAuthToken: () => Promise.resolve(undefined),
  signOut: () => Promise.resolve(true),
};

function isUnconfiguredBrowser(): boolean {
  return !import.meta.env.SSR && !MOCK_MODE_ENABLED && !isNeonAuthConfigured();
}

export function authSessionSource(): Promise<AuthSessionSource> {
  if (isUnconfiguredBrowser()) return Promise.resolve(unconfiguredBrowserSession);
  source ??= loadSource();
  return source;
}

/** Test seam: each case must not inherit the previous case's bound source. */
export function resetAuthSessionSource(): void {
  source = undefined;
}

export async function sendMagicLink(request: MagicLinkRequest): Promise<MagicLinkResult> {
  return (await authSessionSource()).sendMagicLink(request);
}

export async function redeemAuthToken(): Promise<AuthTokenResult> {
  return (await authSessionSource()).redeemAuthToken();
}

export async function fetchAuthToken(): Promise<string | undefined> {
  return (await authSessionSource()).fetchAuthToken();
}

export async function signOutSession(): Promise<boolean> {
  return (await authSessionSource()).signOut();
}
