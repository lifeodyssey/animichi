/**
 * SUT: the persisted rotated-draft lanes — throw-safe reads and writes over
 * the injected Storage seam, the bounded oldest-first eviction, and the
 * rotation persistence a reload depends on.
 */

import { describe, expect, it } from "vitest";
import { createDraftLaneStore, MAX_PERSISTED_DRAFT_LANES } from "../../../src/lib/draft-lanes/draft-lane-storage";

function memoryStorage(): Storage & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    length: 0,
    clear: () => { data.clear(); },
    getItem: (key) => data.get(key) ?? null,
    key: () => null,
    removeItem: (key) => { data.delete(key); },
    setItem: (key, value) => { data.set(key, value); },
  };
}

function throwingStorage(throwsOn: "getItem" | "setItem"): Storage {
  const fail = (): never => { throw new Error("blocked"); };
  const noop = (): void => undefined;
  return {
    length: 0,
    clear: noop,
    getItem: throwsOn === "setItem" ? () => null : fail,
    key: () => null,
    removeItem: noop,
    setItem: throwsOn === "getItem" ? noop : fail,
  };
}

describe("the draft-lane store", () => {
  it("a written rotation reads back for exactly its session", () => {
    const store = createDraftLaneStore(memoryStorage());
    store.write("s-1", "lane-1");
    expect(store.read("s-1")).toBe("lane-1");
    expect(store.read("s-2")).toBeUndefined();
  });

  it("a re-rotation overwrites the previous lane of the same session", () => {
    const store = createDraftLaneStore(memoryStorage());
    store.write("s-1", "lane-1");
    store.write("s-1", "lane-2");
    expect(store.read("s-1")).toBe("lane-2");
  });

});

describe("the eviction bound", () => {
  it("exactly MAX entries all survive — nothing truncates early", () => {
    /* The negative-slice corruption: under the cap the slice start went
     * negative and the store silently held fewer entries than the bound. */
    const store = createDraftLaneStore(memoryStorage());
    for (let index = 0; index < MAX_PERSISTED_DRAFT_LANES; index += 1) store.write(`s-${String(index)}`, `lane-${String(index)}`);
    expect(store.read("s-0")).toBe("lane-0");
    expect(store.read(`s-${String(MAX_PERSISTED_DRAFT_LANES - 1)}`)).toBe(`lane-${String(MAX_PERSISTED_DRAFT_LANES - 1)}`);
  });

  it("the one-past-the-bound write evicts exactly ONE oldest entry", () => {
    const store = createDraftLaneStore(memoryStorage());
    for (let index = 0; index <= MAX_PERSISTED_DRAFT_LANES; index += 1) store.write(`s-${String(index)}`, `lane-${String(index)}`);
    expect(store.read("s-0")).toBeUndefined();
    expect(store.read("s-1")).toBe("lane-1");
    expect(store.read(`s-${String(MAX_PERSISTED_DRAFT_LANES)}`)).toBe(`lane-${String(MAX_PERSISTED_DRAFT_LANES)}`);
  });

  it("a throwing getItem reads as absent instead of crashing", () => {
    const store = createDraftLaneStore(throwingStorage("getItem"));
    expect(store.read("s-1")).toBeUndefined();
    expect(() => { store.write("s-1", "lane-1"); }).not.toThrow();
  });

  it("a throwing setItem loses persistence without throwing", () => {
    const store = createDraftLaneStore(throwingStorage("setItem"));
    expect(() => { store.write("s-1", "lane-1"); }).not.toThrow();
  });

  it("corrupted content reads as absent instead of throwing", () => {
    const storage = memoryStorage();
    storage.setItem("animichi:v2:draft-lanes", "{not json");
    expect(createDraftLaneStore(storage).read("s-1")).toBeUndefined();
  });

  it("non-array content reads as absent", () => {
    const storage = memoryStorage();
    storage.setItem("animichi:v2:draft-lanes", JSON.stringify({ not: "an array" }));
    expect(createDraftLaneStore(storage).read("s-1")).toBeUndefined();
  });

  it("malformed entries drop out one by one instead of sinking the store", () => {
    const storage = memoryStorage();
    storage.setItem("animichi:v2:draft-lanes", JSON.stringify([null, { sessionId: "s-1" }, { sessionId: "s-1", lane: "lane-1" }]));
    expect(createDraftLaneStore(storage).read("s-1")).toBe("lane-1");
  });
});
