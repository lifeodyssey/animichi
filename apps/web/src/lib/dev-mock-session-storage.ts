/** Tab-scoped JSON storage for the dev MSW mock layer only. */
const memory = new Map<string, string>();

function sessionStorageOrUndefined(): Storage | undefined {
  try {
    return typeof globalThis.sessionStorage === "undefined" ? undefined : globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

function fromMemory(key: string): string | null {
  return memory.get(key) ?? null;
}

export function readMockSessionValue(key: string): string | null {
  const pending = fromMemory(key);
  if (pending !== null) return pending;
  try {
    const storage = sessionStorageOrUndefined();
    if (storage !== undefined) return storage.getItem(key);
  } catch {
    // Fall through to the in-memory store.
  }
  return null;
}

function storageWrote(storage: Storage, key: string, value: string): boolean {
  try {
    storage.setItem(key, value);
    memory.delete(key);
    return true;
  } catch {
    return false;
  }
}

export function writeMockSessionValue(key: string, value: string): void {
  const storage = sessionStorageOrUndefined();
  if (storage === undefined || !storageWrote(storage, key, value)) memory.set(key, value);
}

/** Test seam for Node environments where sessionStorage is absent. */
export function resetMockSessionMemory(): void {
  memory.clear();
}
