import type { AuthSessionSource } from "../lib/auth/neon-auth";
import { parseMockAuthMode, type MockAuthMode } from "../lib/auth/dev-mock-auth-mode";
import { readMockAuthModeKey, writeMockAuthModeKey } from "../lib/auth/dev-mock-auth-storage";
import { MOCK_AUTH_STORAGE_KEY } from "./data";

export { parseMockAuthMode };
export type { MockAuthMode };

export const MOCK_AUTH_TOKEN = [
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
  "eyJleHAiOjQxMDI0NDQ4MDAsInN1YiI6ImRldi1tb2NrLXVzZXIifQ",
  "mock-signature",
].join(".");
export const MOCK_AUTH_HEADER = `Bearer ${MOCK_AUTH_TOKEN}`;

/** Whether a mock-layer request carries the dev-only signed-in credential. */
export function isMockAuthorizedRequest(request: Request): boolean {
  return request.headers.get("Authorization") === MOCK_AUTH_HEADER;
}

function readStorage(): MockAuthMode | undefined {
  return parseMockAuthMode(readMockAuthModeKey(MOCK_AUTH_STORAGE_KEY));
}

function writeStorage(mode: MockAuthMode): void {
  writeMockAuthModeKey(MOCK_AUTH_STORAGE_KEY, mode);
}

/** URL `?mockAuth=` wins over the saved tab state; both absent means signed in. */
export function resolveMockAuthMode(search: string, stored: string | null): MockAuthMode {
  const query = parseMockAuthMode(new URLSearchParams(search).get("mockAuth"));
  if (query !== undefined) return query;
  return parseMockAuthMode(stored) ?? "signed-in";
}

export function currentMockAuthMode(): MockAuthMode {
  const search = typeof window === "undefined" ? "" : window.location.search;
  return resolveMockAuthMode(search, readStorage() ?? null);
}

export function setMockAuthMode(mode: MockAuthMode): void {
  writeStorage(mode);
}

export function isMockSignedIn(): boolean {
  return currentMockAuthMode() === "signed-in";
}

export function applyMockAuthQuery(search: string): void {
  const query = parseMockAuthMode(new URLSearchParams(search).get("mockAuth"));
  if (query !== undefined) writeStorage(query);
}

function notSignedIn(): { readonly error: { readonly message: string } } {
  return { error: { message: "Mock auth is signed out. Add ?mockAuth=signed-in to sign in." } };
}

/** Dev-only auth source: a stable fake JWT, no network, no production auth changes. */
export const mockAuthSource: AuthSessionSource = {
  sendMagicLink: () => Promise.resolve("sent"),
  redeemAuthToken: () => Promise.resolve(isMockSignedIn() ? { token: MOCK_AUTH_TOKEN } : notSignedIn()),
  fetchAuthToken: () => Promise.resolve(isMockSignedIn() ? MOCK_AUTH_TOKEN : undefined),
  signOut: () => {
    /* The mock mirrors the real invalidation: signing out flips the tab's
     * mock mode to signed-out, so the reload the host performs does not
     * resurrect the signed-in session. */
    setMockAuthMode("signed-out");
    return Promise.resolve(true);
  },
};
