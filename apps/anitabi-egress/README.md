# anitabi-egress

The fixed-address egress service the catalog fetches anitabi through (#1792).
One Fly app, `animichi-anitabi-egress`, in Tokyo; TypeScript on Node, no
runtime dependencies, no product data, no data-plane credential, and no write
path beyond Redis quota accounting.

The operations, the checks and the hostname are all public — the repository is
public and the design never depended on hiding them. The only things that stay
out of this tree are the signing key, the ceiling store's Private URL (which
carries its own password), all Fly secrets, and the egress address (the upstream
allowlists it; see the guard below).

## What it serves — and all it can serve

```
GET /anitabi/points/{bangumiId}   → https://api.anitabi.cn/bangumi/{id}/points/detail?haveImage=true
GET /anitabi/lite/{bangumiId}     → https://api.anitabi.cn/bangumi/{id}/lite
GET /anitabi/thumb/{plan}/{asset} → https://image.anitabi.cn{decodedPath}?plan={plan}
```

The catalog signs the whole pathname, including `h160` or `h360` and the
unpadded canonical base64url encoding of a persisted screenshot path. The
service checks the raw target before URL normalization can disguise a path.
Decoded paths start with one slash. Each segment contains only ASCII letters,
digits or `._~-`, excluding empty segments, `.` and `..`. No extension is
required. No query, fragment, escape or authority is accepted. The service
adds only the selected plan and follows no redirects on any route.

## Authentication: signed requests, never a token

The caller sends `x-egress-timestamp` (unix seconds) and `x-egress-signature`
(lowercase-hex HMAC-SHA256 over `${timestamp}\n${path}`). The key never
crosses the wire; signatures outside a five-minute window are refused;
comparison is constant-time. The service accepts a current and a previous key
(`INGEST_SIGNING_KEY`, `INGEST_SIGNING_KEY_PREVIOUS`) so rotation needs no
coordinated cut-over.

Every configured key — the service's current and previous, and the catalog's
one — must match `/^[A-Za-z0-9+/]{64}$/`, the shape `openssl rand -base64 48`
writes: 64 unpadded standard-Base64 characters. Generate keys with that
command; it is a requirement on the operator, not a check the service makes.
That shape is the whole check, and it is all a check on a string can be —
nothing readable from one measures a key's randomness or says which generator
produced it, so 64 characters of `a` passes it and must never be used as a
key. A value outside the shape fails both sides closed: the service boots
without a usable configuration and refuses all operations with
`configuration`, and the catalog resolves no key, so an anitabi fetch refuses
rather than sign with a value the service will not accept. A previous key
outside the shape reads as absent, not as an accepted one.

Do not schedule rotation — the two-key window exists so rotation is painless
when there is a reason.

## The ceiling

The 70/30 allocation takes effect only after owner approval and the Fly rollout.
The global limit is the lower of `UPSTREAM_REQUEST_CEILING_PER_HOUR` and 100.
All callers share up to 70 data requests (points and lite combined) and 30
thumbnails per rolling hour. Neither pool can borrow. Each attempt counts,
including failed calls and retries. Up to 35 distinct work IDs may spend data
slots each UTC day. See the [cutover procedure](../../docs/ops/anitabi-egress.md#rate-ceiling)
before enabling traffic on a service without a daily ledger.

The window is the **last 3600 seconds, rolling**: an admission at second `s`
still counts at `s + 3600` and frees its slot at `s + 3601`, so no 60 minutes
hold more than the ceiling, and a burst can no longer spend it at the end of one
clock hour and again at the start of the next. The window lives in an external
store — the Redis `fly redis create` provisions, reached over TCP with RESP at
`CEILING_STORE_URL` (#1810, #1824) — in two sorted sets. One records the
second and tagged random ID of each admission. The other records work IDs
by UTC day. Unclassified old admissions count in both pools until they expire. Each request is one `EVAL` of a
short script (`src/rolling-window-script.ts`) that trims, counts and admits as
one step, on the store's own clock (`TIME`), so every instance spends from one
window on one clock. `CEILING_STORE_URL` is the store's **Private URL**: a
`redis` address with the store's own password inside it, set with
`fly secrets` and required at boot. Keeping the window outside the process is
what makes the promise survive a deploy, a rotation or a crash.

**Fail closed.** A store the service cannot reach means the service cannot
count, and it refuses every request (`ceiling`, with
`detail: ceiling-store-unavailable` in the body) rather than falling back to a
count in memory. A `CEILING_STORE_URL` that is missing, that still carries the
`https://` REST endpoint #1810 used, or that is not a `redis` address at all, is
refused at boot the same way, as `configuration`. A ceiling that is not enforced
is not a ceiling.

A data limit returns 429. Thumbnail exhaustion returns 503 with
`x-egress-response: refused-here`, `x-egress-refusal: ceiling` and body
`detail: unavailable`. The catalog should serve an uncached placeholder and
avoid retrying until capacity returns. Store diagnostics go to the service log — one JSON line per
failed admission, carrying the store's own message and a `code` naming which
reply-set guard fired or how the connection ended. `fly logs` reads it, and
[`docs/ops/anitabi-egress.md`](../../docs/ops/anitabi-egress.md) lists the
codes. The line carries no address and no credential.

## Reading the answers

Every response but one carries `x-egress-response`:

- `relayed-upstream` — status and body are the upstream's, verbatim
  (`content-type` and `retry-after` forwarded).
- `refused-here` — this service refused; `x-egress-refusal` says why:
  `auth`, `ceiling`, `no-such-operation`, `method-not-allowed`,
  `configuration`, or `upstream-timeout`. That vocabulary is the caller's
  (`workers/catalog` classifies by it and knows no other), so a `ceiling`
  refusal caused by an unreachable store says so in the body's `detail`
  rather than in a seventh reason. `upstream-timeout` covers every upstream
  answer the relay could not deliver: none within ten seconds, a broken
  connection or body, a redirect, an oversized body (8 MiB data, 2 MiB thumbnail), or
  a status a response cannot carry. The last two arrived and are named the
  same way, in the body's `detail`: `upstream-body-over-limit` and
  `upstream-status-not-relayable`. A status below 200 never reaches the relay
  (`fetch` itself rejects it), so it is refused with no `detail`.
  `method-not-allowed` is a 405 whose `Allow` header names `GET`, the one
  method this service serves.
- neither — a plain 500: the request failed inside this service in a way none
  of those reasons describes. The caller reads it as `unmarked`. The service's
  log carries one `request-failure` line for it: the error's name, message and
  stack, each capped, and nothing of the request.

Two requests get no answer from this service at all, because Node's HTTP parser
handles them before any code here runs: `CONNECT` closes the socket without a
response, and a request Node cannot parse gets Node's own 400, 417 or 431. The
process keeps serving in both cases.

## The address check

The asset is the allowlisted address; the quiet failure is it changing. The
expected address is **not in this public tree** (a committed hash proves
nothing — IPv4 brute-forces in seconds); it reaches the check through the
`ANITABI_EGRESS_EXPECTED_IPV4` environment variable, held in Pulumi ESC or the
operator's shell. The deploy workflow runs the check, and so can an operator:

```bash
ANITABI_EGRESS_EXPECTED_IPV4=<address> pnpm run check:after-deploy
```

Read-only (`flyctl ips list`, `flyctl machine list`); exit 1 when the address differs
or cannot be read, or when the app does not run one machine, naming no address
in its output.

## Deploy

A merge that changes what runs on Fly starts
[`egress-deploy.yml`](../../.github/workflows/egress-deploy.yml), and the owner
approves the run. It deploys with this package's `deploy:fly` script, the only
deploy command; nobody deploys from their own machine. What the run checks, and
what the owner sets up once, is in
[`docs/ops/anitabi-egress.md`](../../docs/ops/anitabi-egress.md) ("Deployment").

`deploy:fly` uploads the repository root, which the Dockerfile builds from, and
passes `--ha=false`: a plain `flyctl deploy` of an app with no machines creates
two, and this service runs on one. The flag only keeps Fly from creating the
second; it removes none, and `fly scale count 1 --app animichi-anitabi-egress`
removes an extra one.

The first deploy of the rolling window over a service that ran the fixed clock
hour honours the old hourly counters by itself, and a return to the fixed hour
has one exposed hour: both are in
[`docs/ops/anitabi-egress.md`](../../docs/ops/anitabi-egress.md) ("Switching
from the fixed hour", "Going back to the fixed hour").

The app needs three secrets, all set with `fly secrets` and none of them in this
tree: `INGEST_SIGNING_KEY` and its rotation mate `INGEST_SIGNING_KEY_PREVIOUS`,
and `CEILING_STORE_URL`, the Private URL of the store the ceiling counts in. Set
the two signing keys in ONE release —
`fly secrets set INGEST_SIGNING_KEY=<new> INGEST_SIGNING_KEY_PREVIOUS=<old>`,
where `<old>` is the value now current (Fly never shows a secret it already
holds, so it is the one you generated and kept). One release means one restart,
with the old key accepted from the first request after it; set them in two
releases and the restart between them drops the old key first. Update the
caller, then remove the previous key after the overlap window.

`CEILING_STORE_URL` has no ordering to keep: it is the only value holding the
window, so rotating it is setting it. A store the service cannot open refuses
every request until it can. No store is provisioned from this repository — it is
entirely the operator's, like the signing key's Fly copy: `fly redis create`
(primary region `nrt`), then `fly redis status` for the Private URL, then
`fly secrets set CEILING_STORE_URL=<that URL> --app animichi-anitabi-egress`.
Never paste that URL anywhere but `fly secrets`: the password is inside it.
