import assert from "node:assert/strict";
import { after, before, beforeEach, it } from "node:test";
import type { StartedTestContainer } from "testcontainers";
import { STORE_CLOCK, WINDOW_KEY, windowCommand, type ScriptClock } from "../src/rolling-window-script.ts";
import type { UpstreamCharge } from "../src/upstream-ceiling.ts";
import { ARGUMENT_CLOCK, HOUR, redisCli, startRedis } from "./ceiling-over-redis.ts";

// The rolling window must leave the host's ARGV intact. Stock Redis permits
// mutations, so check the original arguments before each real Redis call.
const READ_ONLY_ARGUMENTS = `local supplied = cmsgpack.pack(ARGV)
local function checkedCall(...)
  assert(cmsgpack.pack(ARGV) == supplied, 'Attempt to modify a readonly table')
  return redis.call(...)
end
local redis = { call = checkedCall, error_reply = redis.error_reply }
`;
const WORKS_KEY = "anitabi-egress:upstream-requests:utc-works";
const DATA = { kind: "data", bangumiId: "160209" } as const;
const THUMB = { kind: "thumb" } as const;

let container: StartedTestContainer;
before(async () => {
  container = await startRedis();
});
after(async () => {
  await container.stop();
});
beforeEach(async () => {
  await redisCli(container, "FLUSHDB");
});

function admit(clock: ScriptClock, charge: UpstreamCharge, member: string): Promise<string> {
  const request = { nowSeconds: HOUR, limit: 100, charge };
  const [command, script, ...args] = windowCommand(clock, request, member);
  assert.equal(command, "EVAL");
  assert.ok(script);
  return redisCli(container, command, READ_ONLY_ARGUMENTS + script, ...args);
}

void it("charges only data to the daily ledger with read-only ARGV and Redis TIME", async () => {
  assert.equal(await admit(STORE_CLOCK, DATA, "work"), "1");
  assert.equal(await admit(STORE_CLOCK, THUMB, "preview"), "1");
  assert.equal(await redisCli(container, "ZRANGE", WINDOW_KEY, "0", "-1"), "d:work\ni:preview");
  assert.equal(await redisCli(container, "ZRANGE", WORKS_KEY, "0", "-1"), DATA.bangumiId);
});

void it("keeps the clock argument and both pool tags with read-only ARGV", async () => {
  assert.equal(await admit(ARGUMENT_CLOCK, THUMB, "preview"), "1");
  assert.equal(await admit(ARGUMENT_CLOCK, DATA, "work"), "1");
  assert.equal(await redisCli(container, "ZSCORE", WINDOW_KEY, "i:preview"), String(HOUR));
  assert.equal(await redisCli(container, "ZSCORE", WINDOW_KEY, "d:work"), String(HOUR));
  assert.equal(await redisCli(container, "ZRANGE", WORKS_KEY, "0", "-1"), DATA.bangumiId);
});
