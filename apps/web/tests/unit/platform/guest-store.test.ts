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

  it("propagates a put failure from an outbox mutation and a draft write", async () => {
    const store = createIndexedDbGuestStore({ indexedDB: createFakeIdbFactory({ failPut: true }) });
    await expect(store.appendCheckIn({
      entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T01:00:00.000Z", photoKey: undefined, note: undefined,
    })).rejects.toThrow("put failed");
    await expect(store.writeDraft({
      draftId: "draft-1", createdAt: "2026-12-20T00:00:00.000Z", pointIds: ["a"], clustersJson: "[]",
    })).rejects.toThrow("put failed");
  });

  it("propagates a read failure from an outbox mutation", async () => {
    const store = createIndexedDbGuestStore({ indexedDB: createFakeIdbFactory({ failRead: true }) });
    await expect(store.dropCheckIns(["e-1"])).rejects.toThrow();
  });
});

describe("memory guest store inspection", () => {
  it("returns cloned draft and outbox snapshots without exposing internal state", async () => {
    const store = createMemoryGuestStore();
    expect(store.inspect()).toEqual({ draft: undefined, outbox: [] });
    await store.writeDraft({ draftId: "draft-1", createdAt: "2026-12-20T00:00:00.000Z", pointIds: ["a"], clustersJson: "[]" });
    await store.appendCheckIn({ entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T01:00:00.000Z", photoKey: undefined, note: undefined });
    const snapshot = store.inspect();
    const again = store.inspect();
    expect(snapshot.draft?.draftId).toBe("draft-1");
    expect(snapshot.outbox).toHaveLength(1);
    expect(again.draft).not.toBe(snapshot.draft);
    expect(again.outbox[0]).not.toBe(snapshot.outbox[0]);
  });
});

describe("IndexedDB guest store cross-instance outbox atomicity", () => {
  const ENTRY_ONE = { entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T01:00:00.000Z", photoKey: undefined, note: undefined };
  const ENTRY_TWO = { entryId: "e-2", pointId: "b", checkedInAt: "2026-12-20T02:00:00.000Z", photoKey: undefined, note: undefined };

  it("keeps an entry appended by another store instance while dropping acknowledged entries", async () => {
    const factory = createFakeIdbFactory();
    const first = createIndexedDbGuestStore({ indexedDB: factory });
    const second = createIndexedDbGuestStore({ indexedDB: factory });
    await first.appendCheckIn(ENTRY_ONE);
    await Promise.all([first.dropCheckIns(["e-1"]), second.appendCheckIn(ENTRY_TWO)]);
    expect((await second.readCheckInOutbox()).map((entry) => entry.entryId)).toEqual(["e-2"]);
  });

  it("keeps both entries when two store instances append concurrently", async () => {
    const factory = createFakeIdbFactory();
    const first = createIndexedDbGuestStore({ indexedDB: factory });
    const second = createIndexedDbGuestStore({ indexedDB: factory });
    await Promise.all([first.appendCheckIn(ENTRY_ONE), second.appendCheckIn(ENTRY_TWO)]);
    expect((await first.readCheckInOutbox()).map((entry) => entry.entryId).sort()).toEqual(["e-1", "e-2"]);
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
