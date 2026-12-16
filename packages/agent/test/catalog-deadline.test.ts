import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createCatalogClient } from "@animichi/agent/tools";
import { catalogClock, pendingCatalog, settledWithin } from "./catalog-clock.ts";

void test("a points attempt gets five seconds and its one retry shares the ten-second deadline", async (context) => {
  catalogClock(context);
  const transport = pendingCatalog(2);
  const caller = new AbortController();
  context.after(() => { caller.abort(); context.mock.timers.runAll(); });
  const catalog = createCatalogClient(transport.fetch);
  const completed = assert.rejects(catalog.pointsByBangumiId({ bangumi_id: "123" }, { signal: caller.signal }));
  const first = await transport.received(0);
  context.mock.timers.tick(4_999);
  assert.equal(first.request.signal.aborted, false);
  context.mock.timers.tick(1);
  assert.equal(first.request.signal.aborted, true);
  await setImmediate();
  context.mock.timers.tick(2_000);
  const second = await settledWithin(transport.received(1), "the points retry");
  context.mock.timers.tick(2_999);
  assert.equal(second.request.signal.aborted, false);
  context.mock.timers.tick(1);
  assert.equal(second.request.signal.aborted, true);
  await settledWithin(completed, "the points deadline");
});

void test("resolve allows the upstream search to finish but cuts off the entire call at 25 seconds", async (context) => {
  catalogClock(context);
  const transport = pendingCatalog(1);
  const catalog = createCatalogClient(transport.fetch);
  const completed = assert.rejects(catalog.resolve({ query: "Title" }));
  const { request } = await transport.received(0);
  context.mock.timers.tick(24_999);
  assert.equal(request.signal.aborted, false);
  context.mock.timers.tick(1);
  assert.equal(request.signal.aborted, true);
  await settledWithin(completed, "the resolve deadline");
});

const failures = {
  "native timeout": () => Promise.reject(new DOMException("Native transport expired", "TimeoutError")),
  "503": () => Promise.resolve(new Response("Unavailable", { status: 503 })),
};
for (const [failure, fail] of Object.entries(failures)) {
  void test(`the catalog retries a ${failure} only once`, async (context) => {
    catalogClock(context);
    const requests: Request[] = [];
    const catalog = createCatalogClient((request) => {
      requests.push(request);
      return fail();
    });
    const completed = assert.rejects(catalog.pointsByBangumiId({ bangumi_id: "123" }));
    await setImmediate();
    assert.equal(requests.length, 1);
    context.mock.timers.tick(2_000);
    await setImmediate();
    context.mock.timers.tick(2_000);
    await setImmediate();
    assert.equal(requests.length, 2);
    await settledWithin(completed, "the retry limit");
  });
}
