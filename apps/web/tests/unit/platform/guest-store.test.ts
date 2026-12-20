import { describe, expect, it } from "vitest";
import { createMemoryGuestStore } from "../../../src/platform/guest-store/memory";
import { createIndexedDbGuestStore } from "../../../src/platform/guest-store/indexeddb";
import { createFakeIdbFactory } from "./_fake-idb";
import { defineGuestStoreContract } from "./guest-store-contract";

defineGuestStoreContract("memory guest store", () => createMemoryGuestStore());
defineGuestStoreContract("indexeddb guest store", () => createIndexedDbGuestStore({ indexedDB: createFakeIdbFactory() }));

describe("IndexedDB guest store failure boundary", () => {
  it("rejects operations when no IndexedDB factory exists", async () => {
    const store = createIndexedDbGuestStore({ indexedDB: undefined });
    await expect(store.readDraft()).rejects.toThrow("IndexedDB is unavailable");
  });
});
