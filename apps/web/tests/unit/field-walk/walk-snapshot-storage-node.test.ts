/**
 * SUT: the walk snapshot storage adapter in a host WITHOUT a browser
 * `localStorage` — the SSR/node posture: every read answers undefined, every
 * write is a no-op, and neither ever throws. Complements the jsdom
 * roundtrip test in walk-route-loading.test.ts.
 */

import { describe, expect, it } from "vitest";
import { readWalkSnapshot, removeWalkSnapshot, writeWalkSnapshot } from "../../../src/lib/walk/walk-snapshot-storage";

describe("walk snapshot storage without localStorage", () => {
  it("reads undefined and writes nothing when no storage exists", () => {
    writeWalkSnapshot("route-node", "[]");
    expect(readWalkSnapshot("route-node")).toBeUndefined();
  });

  it("evicts nothing and never throws when no storage exists", () => {
    expect(() => { removeWalkSnapshot("route-node"); }).not.toThrow();
  });
});
