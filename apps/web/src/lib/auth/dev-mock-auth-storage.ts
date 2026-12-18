import type { MockAuthMode } from "./dev-mock-auth-mode";

/** Tab-scoped auth-mode storage for the dev-only MSW mock layer. */
export function readMockAuthModeKey(key: string): string | null {
  try {
    return globalThis.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeMockAuthModeKey(key: string, mode: MockAuthMode): void {
  try {
    globalThis.sessionStorage.setItem(key, mode);
  } catch {
    // Storage can be unavailable (privacy mode); the query parameter still works.
  }
}
