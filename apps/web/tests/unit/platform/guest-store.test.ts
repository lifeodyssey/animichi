import { describe, expect, it, vi } from "vitest";
import { createMemoryGuestStore } from "../../../src/platform/guest-store/memory";
import { createIndexedDbGuestStore } from "../../../src/platform/guest-store/indexeddb";
import { createFakeIdbFactory } from "./_fake-idb";
import { defineGuestStoreContract } from "./guest-store-contract";

const DRAFT = { draftId: "draft-1", createdAt: "2026-12-20T00:00:00.000Z", pointIds: ["a"], clustersJson: "[]" };
const ENTRY = { entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T01:00:00.000Z", photoKey: undefined, note: undefined };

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

describe("IndexedDB guest store error and corruption boundaries", () => {
  it("uses the global indexedDB factory when none is injected", async () => {
    vi.stubGlobal("indexedDB", createFakeIdbFactory());
    try {
      const store = createIndexedDbGuestStore();
      await store.writeDraft(DRAFT);
      expect((await store.readDraft())?.draftId).toBe("draft-1");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("propagates open failures with an error object and with an empty error", async () => {
    const withError = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ failOpen: true, openError: new DOMException("open exploded") }),
    });
    await expect(withError.readDraft()).rejects.toThrow("open exploded");
    const withoutError = createIndexedDbGuestStore({ indexedDB: createFakeIdbFactory({ failOpen: true, openError: null }) });
    await expect(withoutError.readDraft()).rejects.toThrow("IndexedDB open failed");
  });

  it("surfaces fallback messages for errorless read requests", async () => {
    const draftStore = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ failRead: true, errorlessFailures: true }),
    });
    await expect(draftStore.readDraft()).rejects.toThrow("IndexedDB request failed");
    const outboxStore = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ failRead: true, errorlessFailures: true }),
    });
    await expect(outboxStore.dropCheckIns(["e-1"])).rejects.toThrow("IndexedDB request failed");
  });

});

describe("IndexedDB guest store transaction failures", () => {
  it("propagates outbox transaction abort and error events with or without errors", async () => {
    const abortNoError = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ transactionFailure: { kind: "abort" } }),
    });
    await expect(abortNoError.appendCheckIn(ENTRY)).rejects.toThrow("IndexedDB transaction aborted");
    const abortWithError = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ transactionFailure: { kind: "abort", error: new DOMException("aborted by user") } }),
    });
    await expect(abortWithError.appendCheckIn(ENTRY)).rejects.toThrow("aborted by user");
    const errorNoValue = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ transactionFailure: { kind: "error" } }),
    });
    await expect(errorNoValue.appendCheckIn(ENTRY)).rejects.toThrow("IndexedDB transaction failed");
    const errorString = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ transactionFailure: { kind: "error", error: "string tx error" } }),
    });
    await expect(errorString.appendCheckIn(ENTRY)).rejects.toThrow("string tx error");
  });

  it("propagates transaction error events for direct reads and writes", async () => {
    const readStore = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ transactionFailure: { kind: "error", error: new DOMException("read tx failed") } }),
    });
    await expect(readStore.readDraft()).rejects.toThrow("read tx failed");
    const writeStore = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ transactionFailure: { kind: "error" } }),
    });
    await expect(writeStore.writeDraft(DRAFT)).rejects.toThrow("IndexedDB transaction failed");
  });

  it("rejects an outbox mutation when failure cannot abort the transaction", async () => {
    const store = createIndexedDbGuestStore({ indexedDB: createFakeIdbFactory({ failPut: true, ignoreAbort: true }) });
    await expect(store.appendCheckIn(ENTRY)).rejects.toThrow("put failed");
  });

});

describe("IndexedDB guest store corruption and abort boundaries", () => {
  it("ignores malformed stored drafts and invalid outbox entries", async () => {
    const badFields = createIndexedDbGuestStore({ indexedDB: createFakeIdbFactory({ initialDraft: { draftId: 1 } }) });
    expect(await badFields.readDraft()).toBeUndefined();
    const badPoints = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ initialDraft: { ...DRAFT, pointIds: [1] } }),
    });
    expect(await badPoints.readDraft()).toBeUndefined();
    const outbox = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ initialOutbox: ["bad", { entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T01:00:00.000Z" }] }),
    });
    expect((await outbox.readCheckInOutbox()).map((entry) => entry.entryId)).toEqual(["e-1"]);
  });

  it("aborts a write waiting for the database and one whose transaction is aborted mid-put", async () => {
    let openGate = (): void => undefined;
    const gate = new Promise<void>((resolve) => { openGate = resolve; });
    const waiting = createIndexedDbGuestStore({ indexedDB: createFakeIdbFactory({ openGate: gate }) });
    const waitingController = new AbortController();
    const waitingWrite = waiting.writeDraft(DRAFT, { signal: waitingController.signal });
    await Promise.resolve();
    await Promise.resolve();
    waitingController.abort();
    openGate();
    await expect(waitingWrite).rejects.toMatchObject({ name: "AbortError" });

    const aborting = new AbortController();
    const inflight = createIndexedDbGuestStore({
      indexedDB: createFakeIdbFactory({ onPut: () => { aborting.abort(); } }),
    });
    await expect(inflight.writeDraft(DRAFT, { signal: aborting.signal })).rejects.toMatchObject({ name: "AbortError" });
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

describe("memory guest store seeded construction", () => {
  it("clones seeded draft and outbox entries without aliasing the seed", async () => {
    const seedEntry = { entryId: "seed-1", pointId: "a", checkedInAt: "2026-12-20T02:00:00.000Z", photoKey: undefined, note: undefined };
    const store = createMemoryGuestStore({
      draft: { draftId: "seed-draft", createdAt: "2026-12-20T00:00:00.000Z", pointIds: ["a"], clustersJson: "[]" },
      outbox: [seedEntry],
    });
    expect((await store.readDraft())?.draftId).toBe("seed-draft");
    const snapshot = store.inspect();
    expect(snapshot.outbox).toHaveLength(1);
    expect(snapshot.outbox[0]?.entryId).toBe("seed-1");
    expect(snapshot.outbox[0]).not.toBe(seedEntry);
  });
});
