/**
 * The ceiling's window, as the one script the store runs for each request.
 *
 * THE WINDOW is the last 3600 seconds, rolling. An admission at second `s`
 * counts against every request up to second `s + 3600` and frees its slot at
 * `s + 3601`, so any 3600 seconds hold at most the limit, and a burst can no
 * longer spend the ceiling at the end of one clock hour and again at the start
 * of the next, which a fixed hour allowed. The window is a sorted set under one
 * key: a member per admission, scored by its second.
 *
 * ONE CALL. Trim, count, admit and expiry run inside one script, and the store
 * runs a script whole before it runs anything else, so concurrent requests are
 * taken one at a time and a batch is admitted exactly up to the limit. It
 * travels as a plain EVAL in the write that already carries the address's AUTH,
 * so there is no script cache to miss.
 *
 * ONLY ADMISSIONS ARE RECORDED. A refusal adds nothing: a window that counted
 * refusals would never drain while a caller kept retrying, and the limit is a
 * promise about requests that reach the upstream.
 *
 * THE CLOCK IS THE STORE'S. The body reads `now` from a prologue. In the
 * service the prologue is the store's own `TIME`, so every machine of this
 * service shares one clock, and a machine whose clock is wrong cannot move the
 * window. A test hands the store another prologue, one that reads `now` from an
 * argument: a different clock injected, not a branch in this one.
 *
 * The script formats every number it sends with `string.format('%d', …)`,
 * rather than leaning on Lua's implicit number-to-string conversion, which
 * script engines do not all implement alike.
 *
 * THE ANSWER is an integer: `1` admitted, `0` refused. A guard the script
 * cannot pass answers an error whose first word names it, `EXPIRY` or `MEMBER`.
 *
 * THE SWITCH FROM THE FIXED HOUR. The service before the window counted each
 * clock hour in a key of its own, refusals included, and those counts are in
 * the store when the window first runs. So when the window finds itself empty,
 * it reads the counters of this clock hour and the last — named by the egress's
 * clock, the clock that named them — and copies them in as placeholder
 * admissions at its own second, capped at the limit. The requests the old
 * service relayed are honoured, more conservatively than they happened: each
 * holds its slot for a full window from the switch. The read costs nothing
 * while the window has members, and once the old service has been gone two
 * hours its counters have expired, so it finds nothing. It stays because it is
 * also what makes a return to the fixed hour and back safe, while the window is
 * empty at the return.
 */
import surface from "../anitabi-api-surface.json";
import type { AdmissionRequest } from "./upstream-ceiling.ts";

/** The window's length, in the unit the agreement with the upstream is written in. */
const WINDOW_SECONDS = 60 * 60;
const UTC_DAY_SECONDS = 24 * WINDOW_SECONDS;
const WORKS_TTL_SECONDS = 2 * UTC_DAY_SECONDS;
const { dataPerHour, thumbPerHour, worksPerUtcDay } = surface.limits;

/**
 * How long the window's key outlives its last admission: two windows, so the
 * key is never gone while one of its members can still count.
 */
const WINDOW_TTL_SECONDS = 2 * WINDOW_SECONDS;

/**
 * The sorted set holding the last hour's admissions. It names this service and
 * this window and nothing about a deployment: a second instance names the same
 * key, which is the whole mechanism.
 */
export const WINDOW_KEY = "anitabi-egress:upstream-requests:rolling";
const WORKS_KEY = "anitabi-egress:upstream-requests:utc-works";

/** The fixed-hour counter the service before the window kept for the clock hour holding `seconds`. */
function hourlyCounterAt(seconds: number): string {
  const hourStart = seconds - (seconds % WINDOW_SECONDS);
  return `anitabi-egress:upstream-requests:${String(hourStart)}`;
}

/** Where the script's `now` comes from, and the arguments that carry it. */
export interface ScriptClock {
  /** Lua that defines `local now`, in whole seconds, ahead of the window's body. */
  readonly prologue: string;
  /** The arguments the prologue reads, sent after the body's own three. */
  argumentsAt(nowSeconds: number): readonly string[];
}

/** The service's clock: the store's own `TIME`, which no machine of this service can skew. */
export const STORE_CLOCK: ScriptClock = {
  prologue: "local now = tonumber(redis.call('TIME')[1])\n",
  argumentsAt: () => [],
};

// A classified request prepends the work ID or "thumb" to the window arguments.
// Consume it before either clock runs so the injected clock keeps its argument positions.
const READ_CHARGE = "local charge = table.remove(ARGV, 1)\n";

// Count the opposite pool out. Unclassified UUIDs and fixed-hour placeholders
// count against both pools. The scan is bounded by the global ceiling.
export const WINDOW_BODY = `local window, limit = KEYS[1], tonumber(ARGV[1])
local works = KEYS[4]
local day = math.floor(now / ${String(UTC_DAY_SECONDS)})
local function roomFor(pool)
  local used = 0
  for _, member in ipairs(redis.call('ZRANGE', window, 0, -1)) do
    local tag = string.sub(member, 1, 2)
    if tag == pool or (tag ~= 'd:' and tag ~= 'i:') then used = used + 1 end
  end
  if pool == 'i:' then return used < ${String(thumbPerHour)} end
  return used < ${String(dataPerHour)}
end
local function roomForWork(id)
  redis.call('ZREMRANGEBYSCORE', works, '-inf', '(' .. string.format('%d', day))
  if redis.call('ZCOUNT', works, '(' .. string.format('%d', day), '+inf') > 0 then return false end
  return redis.call('ZSCORE', works, id) or redis.call('ZCARD', works) < ${String(worksPerUtcDay)}
end
local stamp = string.format('%d', now)
local function honoured(room)
  local placeholders = {}
  for _, counter in ipairs({KEYS[3], KEYS[2]}) do
    local owed = math.min(room - #placeholders / 2, tonumber(redis.call('GET', counter) or '0'))
    for i = 1, owed do
      table.insert(placeholders, stamp)
      table.insert(placeholders, counter .. '#' .. string.format('%d', i))
    end
  end
  if #placeholders == 0 then return 0 end
  redis.call('ZADD', window, unpack(placeholders))
  redis.call('EXPIRE', window, ARGV[3])
  return #placeholders / 2
end
redis.call('ZREMRANGEBYSCORE', window, '-inf', '(' .. string.format('%d', now - ${String(WINDOW_SECONDS)}))
local count = redis.call('ZCARD', window)
if count == 0 then count = honoured(limit) end
if count >= limit then return 0 end
local member = ARGV[2]
if works then
  local pool = charge == 'thumb' and 'i:' or 'd:'
  if not roomFor(pool) then return 0 end
  if pool == 'd:' and not roomForWork(charge) then return 0 end
  member = pool .. member
elseif not roomFor('i:') or not roomFor('d:') then
  return 0
end
if redis.call('ZADD', window, 'NX', stamp, member) ~= 1 then
  return redis.error_reply('MEMBER the admission was already counted')
end
if redis.call('EXPIRE', window, ARGV[3]) ~= 1 then
  return redis.error_reply('EXPIRY the window was left without an expiry')
end
if works and charge ~= 'thumb' then
  redis.call('ZADD', works, string.format('%d', day), charge)
  if redis.call('EXPIRE', works, ${String(WORKS_TTL_SECONDS)}) ~= 1 then
    return redis.error_reply('EXPIRY the work ledger was left without an expiry')
  end
end
return 1
`;

/** The EVAL that runs the window for one request: the script on `clock`, its keys, and its arguments. */
export function windowCommand(clock: ScriptClock, request: AdmissionRequest, member: string): string[] {
  const keys = [WINDOW_KEY, hourlyCounterAt(request.nowSeconds), hourlyCounterAt(request.nowSeconds - WINDOW_SECONDS)];
  const limit = Math.min(request.limit, surface.agreedUpstreamRequestsPerHour);
  const args = [String(limit), member, String(WINDOW_TTL_SECONDS), ...clock.argumentsAt(request.nowSeconds)];
  const script = clock.prologue + WINDOW_BODY;
  const { charge } = request;
  if (!charge) return ["EVAL", script, String(keys.length), ...keys, ...args];
  keys.push(WORKS_KEY);
  const cost = charge.kind === "thumb" ? "thumb" : charge.bangumiId;
  return ["EVAL", READ_CHARGE + script, String(keys.length), ...keys, cost, ...args];
}
