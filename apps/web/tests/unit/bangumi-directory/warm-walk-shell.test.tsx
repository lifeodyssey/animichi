/**
 * @vitest-environment jsdom
 *
 * SUT: `useWarmWalkShell` (Devin review r9 finding 2) — the first-visit gap:
 * a fresh browser profile has no active service worker on mount, so the
 * warm must survive until `controllerchange` instead of landing nowhere,
 * and an unmounted walk must never post after its time. Differential:
 * before the hook, the message dropped silently whenever the controller was
 * still null at mount.
 */

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useWarmWalkShell } from "../../../src/features/bangumi-directory/register-sw";

afterEach(cleanup);

interface FakeWorkerContainer {
  controller: { postMessage(message: unknown): void } | null;
  readonly posted: unknown[];
  readonly listeners: Map<string, Set<() => void>>;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  takeover(): void;
  listenerCount(): number;
}

function fakeContainer(): FakeWorkerContainer {
  const posted: unknown[] = [];
  const listeners = new Map<string, Set<() => void>>();
  const container: FakeWorkerContainer = {
    controller: null,
    posted,
    listeners,
    addEventListener(type, listener) { listeners.set(type, new Set([...(listeners.get(type) ?? []), listener])); },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    takeover() {
      container.controller = { postMessage: (message) => { posted.push(message); } };
      for (const listener of listeners.get("controllerchange") ?? []) listener();
    },
    listenerCount() { return listeners.get("controllerchange")?.size ?? 0; },
  };
  return container;
}

function Probe(): null {
  useWarmWalkShell("/walk/route-warm");
  return null;
}

function mountWith(container: FakeWorkerContainer): () => void {
  const nav = { serviceWorker: container };
  Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
  const { unmount } = render(<Probe />);
  return unmount;
}

describe("useWarmWalkShell first-visit gap", () => {
  it("posts immediately when a controller is already active", () => {
    const container = fakeContainer();
    container.takeover();
    const unmount = mountWith(container);
    expect(container.posted).toEqual([{ type: "WARM_WALK_SHELL", url: "/walk/route-warm" }]);
    unmount();
  });

  it("a null controller at mount posts once controllerchange fires", () => {
    const container = fakeContainer();
    const unmount = mountWith(container);
    expect(container.posted).toEqual([]);
    expect(container.listenerCount()).toBe(1);
    container.takeover();
    expect(container.posted).toEqual([{ type: "WARM_WALK_SHELL", url: "/walk/route-warm" }]);
    unmount();
  });

  it("unmounting before controllerchange removes the listener — nothing posts after", () => {
    const container = fakeContainer();
    const unmount = mountWith(container);
    expect(container.listenerCount()).toBe(1);
    unmount();
    expect(container.listenerCount()).toBe(0);
    container.takeover();
    expect(container.posted).toEqual([]);
  });

  it("a platform without serviceWorker never throws and never posts", () => {
    Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
    const { unmount } = render(<Probe />);
    unmount();
  });
});
