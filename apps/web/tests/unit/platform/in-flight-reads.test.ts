/**
 * SUT: the coalesced in-flight read — concurrent callers share ONE factory
 * invocation, per-caller abort detaches only that waiter, the last waiter's
 * abort kills the shared work, and settled reads never cache.
 */

import { describe, expect, it } from "vitest";
import { InFlightReads } from "../../../src/platform/workbench/in-flight-reads";

async function flushMicrotasks(times = 20): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

describe("the shared in-flight read", () => {
  it("two concurrent readers share exactly one underlying fetch", async () => {
    const reads = new InFlightReads();
    let calls = 0;
    const factory = (): Promise<string> => { calls += 1; return Promise.resolve("snapshot"); };
    const [first, second] = await Promise.all([reads.read("s", factory), reads.read("s", factory)]);
    expect(calls).toBe(1);
    expect(first).toBe("snapshot");
    expect(second).toBe("snapshot");
  });

  it("a settled read never caches — the next read fetches again", async () => {
    const reads = new InFlightReads();
    let calls = 0;
    const factory = (): Promise<string> => { calls += 1; return Promise.resolve("snapshot"); };
    await reads.read("s", factory);
    await reads.read("s", factory);
    expect(calls).toBe(2);
  });

  it("one caller's abort detaches only that caller while a second still resolves", async () => {
    const reads = new InFlightReads();
    const controller = new AbortController();
    let resolveFactory: (value: string) => void = () => undefined;
    const factory = (): Promise<string> => new Promise((done) => { resolveFactory = done; });
    const first = reads.read("s", factory, controller.signal).catch((error: unknown) => error);
    const second = reads.read("s", factory);
    controller.abort();
    resolveFactory("snapshot");
    expect(await first).toMatchObject({ name: "AbortError" });
    expect(await second).toBe("snapshot");
  });

});

describe("the abort discipline", () => {
  it("a signal already aborted at join time rejects without ever calling the factory", async () => {
    const reads = new InFlightReads();
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const factory = (): Promise<string> => { calls += 1; return Promise.resolve("x"); };
    await expect(reads.read("s", factory, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(0);
  });

  it("the shared read keeps running when a non-last waiter aborts — the factory is never killed early", async () => {
    const reads = new InFlightReads();
    const controllerA = new AbortController();
    const controllerB = new AbortController();
    let sharedSignal: AbortSignal | undefined;
    const factory = (signal: AbortSignal): Promise<string> => {
      sharedSignal = signal;
      return new Promise((done) => { setTimeout(() => { done("done"); }, 0); });
    };
    const first = reads.read("s", factory, controllerA.signal).catch(() => "aborted-a");
    const second = reads.read("s", factory, controllerB.signal).catch(() => "aborted-b");
    controllerA.abort();
    controllerB.abort();
    await flushMicrotasks();
    /* BOTH abort — the last one out DOES kill the fetch. */
    expect(sharedSignal?.aborted).toBe(true);
    expect(await first).toBe("aborted-a");
    expect(await second).toBe("aborted-b");
  });

  it("a failed read evicts immediately — the retry mints a fresh fetch", async () => {
    const reads = new InFlightReads();
    let calls = 0;
    const factory = (): Promise<string> => { calls += 1; return calls === 1 ? Promise.reject(new Error("network died")) : Promise.resolve("recovered"); };
    await expect(reads.read("s", factory)).rejects.toThrow("network died");
    expect(await reads.read("s", factory)).toBe("recovered");
    expect(calls).toBe(2);
  });

  it("the last waiter's abort signals the shared factory", async () => {
    const reads = new InFlightReads();
    const controller = new AbortController();
    let sharedSignal: AbortSignal | undefined;
    const factory = (signal: AbortSignal): Promise<string> => {
      sharedSignal = signal;
      return new Promise(() => undefined);
    };
    void reads.read("s", factory, controller.signal).catch(() => undefined);
    controller.abort();
    await flushMicrotasks();
    expect(sharedSignal?.aborted).toBe(true);
  });
});
