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

describe("IndexedDB guest store write cancellation", () => {
  it("drops a queued draft write when its signal aborts before it starts", async () => {
    const store = createIndexedDbGuestStore({ indexedDB: createFakeIdbFactory() });
    const first = store.writeDraft({ draftId: "draft-1", createdAt: "2026-12-20T00:00:00.000Z", pointIds: ["a"], clustersJson: "[]" });
    const controller = new AbortController();
    const second = store.writeDraft({ draftId: "draft-2", createdAt: "2026-12-20T00:00:00.000Z", pointIds: ["b"], clustersJson: "[]" }, { signal: controller.signal });
    controller.abort();
    await first;
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    expect((await store.readDraft())?.draftId).toBe("draft-1");
  });
});
