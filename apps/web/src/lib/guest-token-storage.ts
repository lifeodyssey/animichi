/**
 * Browser-storage adapter for the v2 guest capability token. The
 * state-ownership gate confines `localStorage` references to named adapters
 * like this one; `edge-http.ts` imports the helpers instead of touching
 * browser storage directly.
 */

export interface GuestTokenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function defaultGuestTokenStorage(): GuestTokenStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function readGuestToken(storage: GuestTokenStorage | null | undefined, key: string): string | undefined {
  if (storage === undefined || storage === null) return undefined;
  try {
    const token = storage.getItem(key);
    return token !== null && token.length > 0 ? token : undefined;
  } catch {
    return undefined;
  }
}

export function writeGuestToken(storage: GuestTokenStorage | null | undefined, key: string, token: string): void {
  if (storage === undefined || storage === null) return;
  try {
    storage.setItem(key, token);
  } catch {
    return;
  }
}
