# Anitabi egress service

How the catalog reaches `api.anitabi.cn` and `image.anitabi.cn` from an address the upstream can allowlist, and how to
operate that service. Companion to [`deployment.md`](./deployment.md) (which covers everything else that
deploys) and [`secrets.md`](./secrets.md).

**No address and no secret value appears in this file.** The egress address is the thing an
upstream allowlists; this repository is public, so publishing it would announce which address
holds that privilege. Read the live value from Fly (below) when you need it.

## Why this exists

Cloudflare Workers egress from a shared IP pool whose reputation we do not control. The upstream
began refusing us with a Cloudflare challenge page (HTTP 403) — not because of the endpoints we
call, which are both documented, and not because we touched their main domain, which product code
never does. The upstream operator offered to allowlist a specific address instead.

Cloudflare's own dedicated egress IP is Enterprise-only. A survey of the alternatives found the
cheap hosted proxies use *shared* addresses on their entry tiers, which would return us to the
same problem. So: one small service on Fly with a static egress address, doing nothing else.

The service landed in #1792 (2026-09-19); the licence-compliance half — attribution and image
sizing — landed in #1791 the day before.

## Deployment

`.github/workflows/egress-deploy.yml` deploys this service
([ADR 0011](../adr/0011-egress-deployment.md)). A merge that changes what runs on Fly starts it, and it
waits for the owner at the `production` environment. The prompt to approve is **"Egress / deploy"**; a
waiting "CD / production" is the full promotion. Only the owner dispatches it by hand, which deploys
`main` as it is. A manual dispatch can set `allow_during_daily_window` to skip only the daily catalog
run window check below; the address, public IPv4 and one-machine checks always apply, and a push run
can never enable it.

If two runs are waiting, reject the older one: a waiting run holds the newer one back, and approving it
deploys the older commit first.

| The run checks | When it is wrong |
|---|---|
| Before: the egress address is the allowlisted one | It stops and changes nothing. See "If ingest starts failing", item 3 |
| Before: the app has a public IPv4 address | It stops. Run `fly ips allocate-v4 --shared --app animichi-anitabi-egress` (free) and re-run the job. Fly adds one by itself only to an app that holds no address at all, and this one holds its egress pair |
| Before: at most one machine | It stops. Run `fly scale count 1 --app animichi-anitabi-egress` and re-run the job |
| Before: it is not between 05:50 and 06:30 UTC | It stops, so a deploy does not land on the 06:00 daily run. Re-run the job later, or dispatch it by hand with `allow_during_daily_window` to skip only this check |
| After: an unsigned request is refused as `auth` | It returns to the image the app ran before, and the run stays failed. A first deploy has none to return to. A bad `fly.toml` needs a reverted merge: only the image goes back |
| After: the address is unchanged, and one machine runs | The run fails and changes nothing more |

Right after a first deploy the new machine may take a while to use the egress address
([Fly](https://fly.io/docs/networking/egress-ips/)), and the upstream refuses what leaves from another
one. Production's hourly job runs at :17 UTC. Approve a first deploy just after it finishes.

### What the owner sets up once

The run reads two values from the Pulumi ESC environment `lifeodyssey/animichi/egress`. The owner sets
them in their own terminal, and neither value is printed:

```bash
pulumi env init lifeodyssey/animichi/egress

# A Fly token that can manage this one app, for half a year.
fly tokens create deploy --app animichi-anitabi-egress --name egress-deploy --expiry 4380h \
  | tr -d '\r\n' \
  | pulumi env set lifeodyssey/animichi/egress environmentVariables.FLY_API_TOKEN --secret --string --file -

# The egress address the app holds now. Confirm first that it is the allowlisted one.
fly ips list --app animichi-anitabi-egress --json \
  | jq -j '.[] | select(.Type == "egress_v4") | .Address' \
  | pulumi env set lifeodyssey/animichi/egress environmentVariables.ANITABI_EGRESS_EXPECTED_IPV4 --secret --string --file -
```

When the token expires, the next deploy fails and the running service is unaffected. Run the second
command again.

## What it is

One Fly app, `animichi-anitabi-egress`, in Tokyo (`nrt`). Its own app, because
`fly ips allocate-egress` allocates per app: **the app boundary is the allowlisted-address
boundary**, and nothing else may share that identity.

It exposes named operations only:

```
GET /anitabi/points/{bangumiId}
GET /anitabi/lite/{bangumiId}
GET /anitabi/thumb/{h160|h360}/{asset}
```

For thumbnails, sign the plan and asset as part of the path. The asset is the canonical
unpadded base64url encoding of the screenshot's root-relative path. The catalog must derive it
from a published point. Fly checks the raw target and decoded segments, fixes the HTTPS image
origin and adds only `?plan=h160` or `?plan=h360`. No caller query, fragment or redirect is allowed.

The service builds the upstream URL itself. There is no "target" parameter anywhere in it. This
is the control that survives a leaked credential: with the key in hand, the worst an attacker can
do is ask for public landmark data. No code path can express another host — and the connection set
is that one URL, since a `Location` header on the upstream's answer is refused rather than followed
(`redirect: "error"`, #1806).

A forwarder taking a URL plus an allowlist would **not** be equivalent. An allowlist is
configuration and drifts; an API surface is code and goes through review.

## Authentication

The caller signs, it does not send a token. An HMAC over the timestamp and request path, with the
signature and timestamp in headers — the key itself never crosses the wire, a captured request
cannot be replayed past a short window, and no credential can land in a log.

Caller IP allowlisting is impossible here, and the reason is the whole point of this service:
Workers have no stable egress address.

The service accepts a current and a previous key, so rotation needs no coordinated cut-over: add
the new key, switch the caller, drop the old one. **Do not schedule rotation.** With the narrow
API, a leaked key buys public data until the rate ceiling refuses; a calendar ritual would cost
more than it protects. The two-key window exists so rotation is painless when there is a reason.

## Rate ceiling

The launch manifest has 21 distinct works (3 × 7), within the shared limit of 35 per UTC day.
The approved ceiling is **28 work attempts per UTC day** (21 scheduled plus up to seven rerun
attempts). Each attempt can send one points request and one transient retry. Even if all run
within one rolling hour, 28 × 2 = 56 data requests fit the 70 data and 100 total request limits.
Other traffic shares those pools, so admission can still refuse a request.

Cron and manual recovery share one `catalog_runs` ledger per UTC day, keyed by
`launch-usage-YYYY-MM-DD` with status `ledger`. The first claim locks that row and charges
each pre-existing launch run for at least seven works, including crashed starts. A larger
recorded `workUsed` counts in full up to the daily ceiling. Later claims check that the
remaining allowance covers every missing work before inserting a run.

Each work reserves a key for its run ID and work ID immediately before it starts. A transport
retry reuses the reservation. A new run spends another attempt even for the same work.
Reservations follow the actual UTC day across midnight. A competing reservation can still
exhaust the allowance after preflight. In that case the batch stops before the next fetch
and keeps earlier commits. The distinct-work ledger and Fly limits still apply.

**100 upstream requests in any 60 minutes**, enforced by the service regardless of what the caller
asks.

**The 70/30 split and daily ledger take effect only after the owner approves the allocation
and upgrades Fly.** Stop all scheduled and manual fetches in both environments before cutover.
The previous release recorded no daily IDs. Keep traffic stopped until the next UTC day and
until all machines run the approved release. Repeat this pause after a rollback to a release
without a ledger. Preserve the Redis store throughout.

Production and staging, manual and scheduled requests, and every instance share the same
100 slots. Points and lite together may spend 70, thumbnails 30, without borrowing. Each attempt
consumes a slot before sending, including failures and retries. The same Lua invocation limits
data operations to 35 distinct work IDs per UTC day. Repeated IDs spend another hourly slot.
The original rolling key remains in use. Unclassified members and fixed-hour placeholders count
once toward the total and against both pools until they age out.

An exhausted data request keeps the marked 429 `ceiling`. Thumbnail exhaustion returns 503
with `x-egress-response: refused-here`, `x-egress-refusal: ceiling` and JSON `detail: unavailable`.
The catalog should immediately serve a no-store placeholder and avoid retries until the window
reopens. Neither response represents an upstream 403 or 429.

The window is the **last 3600 seconds, rolling**. An admission at second `s` still counts at
`s + 3600` and frees its slot at `s + 3601`, so no 3600 seconds hold more than the ceiling. A fixed
clock hour, which this service enforced until the window moved, let a burst spend the whole ceiling
at the end of one hour and again at the start of the next: two budgets inside two minutes.

**Each request is one call to the store.** The store runs one short script per request
(`apps/anitabi-egress/src/rolling-window-script.ts`) that drops the admissions older than the window,
counts the rest, and admits the request only while the count is under the ceiling. It runs as one
step, so concurrent requests are taken one at a time and a batch is admitted exactly up to what is
left. A refused request is not recorded: a window that counted refusals would never drain while a
caller kept retrying. The script reads the store's own clock (`TIME`), so every machine of this
service shares one clock, and a machine whose clock is wrong cannot move the window.

**What a request costs the store.** Upstash, which runs Fly's Redis, bills a script as one command
plus one for each command it runs, and does not bill `AUTH`
([billing](https://upstash.com/docs/redis/overall/billing)). The global check costs four commands
(`EVAL`, `TIME`, `ZREMRANGEBYSCORE`, `ZCARD`). When space remains, `ZRANGE` reads at most
100 members to check the pool. Recording an admission adds `ZADD` and `EXPIRE`. A thumbnail
therefore costs seven commands. Data also trims and checks the daily ledger
(`ZREMRANGEBYSCORE`, `ZCOUNT`, `ZSCORE`, plus `ZCARD` for a new ID), then writes it
(`ZADD`, `EXPIRE`), for 12 commands on a repeat or 13 on a new ID. Refusals stop at the
failed check. An empty window adds two reads (`GET`, `GET`, below).

**Switching from the fixed hour.** The service before the window counted each clock hour in a key of
its own (`anitabi-egress:upstream-requests:<hour start>`), refusals included. When the window finds
itself empty — the first request after the deploy — the script reads this clock hour's counter and
the last one's, named by the egress's clock as the old service named them, and copies them in as
placeholder admissions at its own second, capped at the ceiling. What the old service relayed is
honoured, more conservatively than it happened: each placeholder holds its slot for a full window
from the switch. Copying costs two more billed commands (`ZADD`, `EXPIRE`) once; the read runs only
while the window is empty, and the old counters expire two hours after the old service's last
request. A count can be honoured twice — at the switch, and again from the "last hour" slot if the
window empties within those two hours — so capacity can stay reduced for up to two hours after the
deploy. Deploy at a quiet time, away from the 06:00 UTC daily run, with `fly status` showing one
machine: Fly replaces machines one by one, so with two the old and the new code would run side by
side for the length of the deploy, and neither sees the other's admissions.

**Going back to the fixed hour.** The old code reads only its own clock-hour counter, never the
window, so in the clock hour of a return it can admit up to the ceiling on top of what the window
admitted in the hour before. Pause traffic through the next UTC day and wait at least 3601 seconds after the last admission. Coming forward again is covered by the
same copy only if the window is empty at that moment: if it still holds admissions under an hour
old, what the old code admitted in between is not read.

**The window lives in an external store, not in the process** (#1810). A deploy, a secret rotation
or a crash used to start a fresh hour, so the service could relay a second hour's worth inside the
upstream's original one while this file stated the ceiling as enforced. The window now survives all
three, and a second instance spends from the same budget as the first.

The store is the Redis that `fly redis create` provisions — one small instance in the app's own
primary region, holding two sorted sets. The rolling window records the second and a tagged random
ID for each admission. The daily ledger records public work IDs scored by UTC day. It is reached over TCP with RESP at
`CEILING_STORE_URL`, which is the store's **Private URL** and nothing else: a `redis` address with
the store's own password inside it, set as one `fly secrets` value on this app. It is required at
boot — without a store it can dial, the service has no ceiling to enforce and refuses every request
with `configuration` rather than running uncounted.

**Why not Upstash REST.** #1810 first chose an HTTPS `/pipeline` endpoint addressed by a second
secret. Fly's Redis extension is not that product: it hands out one TCP Private URL, `fly redis
status` prints nothing an HTTPS adapter could be filled from, and a `CEILING_STORE_URL` left over
from that shape fails closed at boot rather than being dialed as if it were Redis (#1824).

**When the store is down, the service refuses.** It does not fall back to counting in memory — an
unreachable store must not silently restore the behaviour this replaced. The refusal is the ceiling's
own, marked as ours so the caller never reads it as an upstream answer, and its body names the cause
the reason header cannot:

```json
{"refusedBy":"anitabi-egress","reason":"ceiling","detail":"ceiling-store-unavailable"}
```

`x-egress-refusal` still says `ceiling` on purpose. That header is a vocabulary the caller classifies
by — `workers/catalog` knows six reasons and reads an unknown one as `unmarked`, "this answer did not
come from the egress service", which would be false. The body distinguishes quota exhaustion from a store failure.

**Store diagnostics** appear in `fly logs` as one JSON line per failed admission.

```json
{"event":"ceiling-store-failure","code":"expiry","message":"the ceiling store did not give the window an expiry"}
```

`code` is the finding, and it is what `fly logs` is filtered by. Four of them are the reply-set guards
#1825 added, one per way a store's answers can look like a decision without being one — `reply-count`
(it answered a conversation it was not asked), `credential` (it refused the credential the address
carries), `expiry` (the script could not give the window a timeout, so the key would never die),
`decision` (the script answered neither `1`, admitted, nor `0`, refused; the message carries what the
store said instead, such as a `WRONGTYPE` error). The rest are the ways the connection itself ends:
`oversized-reply`, `timeout`, `connection`, `hang-up`, and `unreachable` — a rejection naming none of
the others, which in this service is the dial, its own socket error travelling in `message`.

`message` is the store's own words. The line carries **no address and no credential**: the Private URL
holds a password, and a diagnostic that printed it would leak the credential it was added to debug.

**Why a dedicated store.** The service has no Neon credentials and cannot read or write user
data. Redis holds only the rolling admission window and UTC work ledger. A compromised caller
can spend quota, so preserve both sets when rotating the store credential.

The ceiling also protects against caller errors. #1784 found a refused job being re-queued hourly for six hours. The
ceiling is what stops a caller-side bug from spending the relationship.

The hourly ceiling counts **requests** and the daily ledger counts distinct IDs. Meanwhile, `workers/catalog/src/cron-config.ts`'s caps count **works**, and
a work's egress cost is derived from the scheduled ingest code. A contract test converts between
them across every rolling 60-minute window so raising a work cap, shifting a cron, or adding an
egress call cannot silently exceed the 70-request data pool.

## Three ways a fetch fails, and they are not interchangeable

| refused by | meaning | what to do |
|---|---|---|
| upstream | they said no (401/403) | talk to them |
| upstream | 5xx, 408 or 429 | Normal ingest retries all three. Launch retries 5xx and 408 once and stops the slot on 429. |
| **this service** | rate ceiling — or the store behind it — or auth | **wait for capacity, fix the caller or restore the store** |

The third is the one that misleads: if our own ceiling looked like an upstream refusal, we would
believe we had been blocked again and spend the relationship asking about it. The service marks
its own refusals distinguishably, and `workers/catalog` maps the three onto distinct failure
codes. Their retry behaviour differs too — hourly capacity returns as requests age out, while new work IDs may have to wait for UTC midnight.

The service's own `upstream-timeout` (504) is the relay failing to deliver the upstream's answer: none
within ten seconds, a broken connection or body, or a redirect. Two answers that did arrive are refused
the same way, and the body's `detail` says which, for the reason the ceiling's detail travels there:
`upstream-body-over-limit` (8 MiB for data, 2 MiB for thumbnails) or
`upstream-status-not-relayable` (a status a response cannot carry). `workers/catalog` records the
reason, not the body, so the detail is for whoever reads the answer itself.

One answer carries no marker at all: a plain 500, which the service gives a request that failed
inside it in a way no refusal reason describes. The caller reads it as `unmarked`, so the cause is
on `fly logs` instead, as one line per such request:

```json
{"event":"request-failure","error":"TypeError","message":"…","stack":"…"}
```

`error`, `message` and `stack` are the error's own name, message and stack, each capped at 500
characters. The line carries nothing of the request: no path, no query, no header.

## Operating it

Every command needs `fly auth login` first. Read-only commands are safe to run any time.

```bash
# Which address the upstream allowlisted. Read it here; it is not in the repo.
fly ips list --app animichi-anitabi-egress

# Health and recent activity
fly status --app animichi-anitabi-egress
fly logs   --app animichi-anitabi-egress

# The ceiling's window. THE LAST HOUR'S ADMISSIONS live behind this one
# value, and the service refuses every request without a store it can dial.
# `fly redis create` provisions the store; its `status` prints the Private URL,
# which is the whole configuration. Never paste that URL into this repository,
# an issue, or a chat — the password is inside it.
fly redis create --primary-region nrt --name animichi-anitabi-egress-ceiling
fly redis status animichi-anitabi-egress-ceiling   # prints the Private URL

fly secrets set CEILING_STORE_URL="redis://<user>:<password>@<host>:<port>" \
  --app animichi-anitabi-egress --stage
fly secrets deploy --app animichi-anitabi-egress

# Rotate the signing key. Generate locally; never paste a value into a PR,
# an issue, or a chat. Fly never shows a secret's value, so `<the current key>`
# is the one you generated and kept. `--stage` holds the change and the one
# `fly secrets deploy` below is the only restart: BOTH values go in ONE
# release, so the release that installs the new key still accepts the old.
# This is ordering (1); ordering (2) is the caller, and it comes after.
# See "Rotation has two orderings" below.
fly secrets set INGEST_SIGNING_KEY="$(openssl rand -base64 48)" \
  INGEST_SIGNING_KEY_PREVIOUS="<the current key>" \
  --app animichi-anitabi-egress --stage
fly secrets deploy --app animichi-anitabi-egress
```

The store's password is the provider's value, not one this repository generates, so it is not held to
the signing key's 64-character shape: a value the store will not open is refused by the store
(`NOAUTH`/`WRONGPASS`), which the ceiling turns into the same refusal an unreachable store produces.
Rotate it the way you set it, alone in one release — nothing else holds it, so there is no ordering to
keep. Keep the same store. If the store must be replaced, pause all traffic until both the next UTC
day and at least 3601 seconds after the last admission. An empty store has neither ledger.

**The live store is operator-provisioned, and this change provisions none.** No store is created by
the repository: the values are the operator's, set on the Fly app as above, in the same category as
the signing key's Fly copy — the one input here that Pulumi does not manage (the ESC/Secrets Store
chain in #1812 provisions the *caller's* copy of the signing key, and stops at the Worker).

**Provisioning it is the operator's step, never CD's** — #1824 landed the code that reads it on
2026-09-21, and the store itself is set by hand: `fly redis create` with primary region `nrt`,
then `fly secrets set CEILING_STORE_URL="<the Private URL from fly redis status>" --app
animichi-anitabi-egress`. Two steps, and the second is the only one that touches the app. Until it
runs, the service has no store and refuses every request with `configuration` — loudly, which is what
that refusal is for.

### Rotation has two orderings

They are not two wordings of one rule. They order two different things — the two keys inside the Fly
app, and the Fly app against the caller's copy — so both apply, and a reader who collapses them
keeps only one and ends up with callers refused. Follow them in this sequence.

1. **Within Fly: both keys go in ONE release.** The command above sets the new
   `INGEST_SIGNING_KEY` and the old value as `INGEST_SIGNING_KEY_PREVIOUS` together, and its single
   `fly secrets deploy` is the only restart, so the release that installs the new key still accepts
   the old one. Set them in two releases and the restart between them drops the old key while
   callers are still signing with it.
2. **Across systems: Fly goes first.** `workers/catalog` binds `INGEST_SIGNING_KEY` from the
   Cloudflare Secrets Store, written by the `infra/database-access` stack from owner-set ESC
   config. Put **the same value** you generated above there only once the release is live: until
   the ESC edit and the apply catch up, the caller is still signing with the old key, which this
   release accepts as its previous key. Reverse it and the caller signs with a key the service has
   not been told about, which is refused. See [`secrets.md`](./secrets.md).
3. **Then drop the previous key**, in a later release, once the caller is confirmed on the new one.

That store entry is never set by hand. A Secrets Store secret name is unique within its store and
create does not adopt one, so a hand-made `INGEST_SIGNING_KEY` there would be a second authority
for a value the service already holds — and the stack's create would fail rather than adopt it.
The caller's copy is `pulumiConfig.animichi-neon-secrets:INGEST_SIGNING_KEY` in
`lifeodyssey/animichi/staging` or `…/prod` (`fn::secret`), applied by Pulumi, never by CI.

## Production's first catalog seed (owner decision, 2026-12-28)

Production fetches fresh source data through Fly, validates the complete catalog and publishes
a public snapshot to R2. Staging imports that snapshot with read-only access to the production
source. Keep staging upstream ingest off. Never seed production from staging or copy old points.

The catalog rollout must separately enable production batches and staging import. The
[rate ceiling](#rate-ceiling) includes rerun capacity. Cron schedules only the initial attempt
for each batch. Skip verified works on later passes and wait for earlier batches to verify
before starting the next batch. A skipped slot can take its first claim after its scheduled
start. A failed or partial first attempt can take one more claim that day, suffixed `-r2`.
The [production rerun workflow](deployment.md#manual-launch-recovery) waits synchronously
for one authenticated HTTP call. It shares cron's 28 work attempts per UTC day. A timeout
can leave a running claim. Inspect the run before retrying. Only the next attempt can
reclaim a running predecessor older than 15 minutes.

Retry a transient 5xx, 408 or transport failure at most once with jitter through shared
admission. Record a persistent failure, an empty result, a validation failure or an egress
`upstream-timeout` against that work and continue with the remaining works. A 429 or system
refusal (`ceiling`, `auth`, `configuration`, `unmarked`, `no-such-operation` or
`method-not-allowed`) stops the slot immediately without retry. Publish only once 21/21 works
verify. If activation is missing, retry publication from the latest valid batch C run without
fetching any works again.

## If ingest starts failing

Work in this order; the first two are free and rule out most of it.

1. **Which refusal is it?** Read the failure code on the `ingest_jobs` row. Our own ceiling and an
   upstream 403 are different problems with different fixes — see the table above.
2. **Which ceiling refusal is it?** A `ceiling` refusal the service marked carries a body, and
   `detail: ceiling-store-unavailable` means the window could not be read: a store problem, not
   traffic. `fly logs --app animichi-anitabi-egress` then carries that failure's own line, whose `code`
   names which guard fired or how the connection ended — that is the *why*, and it is deliberately not
   in the caller's body. If the budget itself ran out, the caller is spending more than the agreement
   allows. If it did not, `fly secrets list --app animichi-anitabi-egress` first — the service refuses
   everything with `configuration` when the store's address is missing, unreadable, or not a `redis`
   address, so a secret that was never set (or a leftover `https://` one from #1810) and a store that is
   down look different from outside.
3. **Has the address changed?** `fly ips list` against the value the deploy checks. An egress address
   is allocated once and persists across deploys, so a change here is unexpected and would mean
   the allowlist silently stopped matching. **This is the failure that is quiet**: nothing breaks
   loudly, ingest simply stops succeeding.
4. **Is the service up?** `fly status`, then `fly logs`.
5. **Did the upstream change its terms?** Their API document is the source of truth for which
   endpoints and image sizes are allowed; it also forbids requesting the main domain in any
   scenario.
6. **Did the upstream change the shape of its points?** `no_coordinates` on an `ingest_jobs` row
   means the answer held points and not one carried a usable coordinate: nothing was stored and the
   work rests a day. Read the `raw_anitabi` payload kept for that work before requesting anything
   yourself. The alarm's own line names the episode — `ingest.upstream_refused` for a refusal,
   `ingest.upstream_no_coordinates` for this one — once per source per episode: the hourly drain
   writes it when its park is the episode's first record, the 06:00 run when no live drain record
   stands.

## What this service must never have

No Neon credential, user data, product writes or caller-selected host. The service writes only
quota records in Redis. Its rolling window stores times and tagged random IDs, and its UTC daily
ledger stores public work IDs. Neither set contains image paths, credentials or catalog payloads.
