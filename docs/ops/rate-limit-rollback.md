# Edge Rate-Limit Layered Rollback Manual (issue #680)

## Why this exists

The edge worker's rate limiting is a **layered** system (issue #680): a coarse
best-effort Cloudflare-native `ratelimit` binding plus an exact durable tier in
an `EDGE_GUARD` Durable Object. A rollback must therefore be **layered** too —
the right lever depends on which tier misbehaved, and the changes are ordered
so the cheapest, most reversible control is used first. **No automation** is
used to roll back (decision 2026-08-03): every step here is a deliberate,
operator-triggered action with a recorded outcome.

## The tiers at a glance

| Tier | Primitive | What it governs | Misbehaviours |
|---|---|---|---|
| WAF/IP | zone `http_ratelimit` ruleset (`infra/src/hardening.ts`) | coarse network floods on `/v1` | over/under-challenging at the edge of the network |
| Native burst | Cloudflare `ratelimit` binding (`workers/api/wrangler.toml` `[[ratelimit]]`, `env.RATE_LIMITER`) | best-effort per-key burst for the cacheable public catalog reads (`/catalog/public/anime-overview/{id}`, `/catalog/public/popular`), `/img/*` cache MISSES (edge-cache hits are unmetered and ride their own `img:` key family), `/v1/turnstile/verify` (anonymous and the authenticated early return), the authenticated reads (`GET /v1/conversations*`, `GET /v1/users/*` on their own `authed-read:` keys), anonymous conversation reads + the coarse outer wall for the durable classes | false 429s (over-tight native-cell limits on a cacheable read), or silently letting floods through |
| Durable exact | `EDGE_GUARD` DO (`workers/api/src/protect/rate-limiter.ts`, `edge-guard.ts`) | exact per-identity high-cost/write windows (chat, BYOK, session adoption, users mutations); fails closed on outage | stuck 503 `rate_limit_unavailable`, wrong identity key, a burst window that never resets |
| Daily quota | $EDGE_GUARD budget latch + native admission (`daily_usage` / `anon_daily_message_count`) | anonymous daily cost/message ceilings | early budget lockout (403 `anon_budget_exhausted`) |
| Signed-in daily quota | native admission (`daily_usage` plus turns in flight in `agent_admissions` / `user_daily_message_count`) | all members' shared daily cost, each member's daily messages; BYOK turns are exempt | members refused too early (403 `user_budget_exhausted` / `user_quota_exhausted`) |

Every tier's limiter selection and failure mode is decided by ONE route policy:
each route in the gateway's route table (`workers/api/src/gateway/route-table.ts`)
names its rate cell from `workers/api/src/gateway/rate-policy.ts`. A cell
carries the operation's cost and its limiter kind; the failure mode follows
from the limiter kind, as the guard's own policy. The identity key is not a
cell property: the route's service derives it, for a signed-in caller from
its verified user id (`workers/api/src/protect/rate-limiter.ts`
`authenticatedRateLimitKey`), for a visitor from its anonymous identity
(`workers/api/src/identity/anonymous-id.ts` `resolveAnonymous`), and for a
public read from the platform's connecting IP (`workers/api/src/gateway/read-key.ts`
`publicReadKey`). Nor is the retry contract: the typed
429 with `Retry-After` and the documented fields is built by
`workers/api/src/gateway/responses.ts` `rateLimitedResponse`. Routing never
hand-picks a guard: every route passes its cell to the enforcement seam
(`workers/api/src/protect/burst-guard.ts` `guardPolicy`), which routes a
durable cell to the fail-closed `EDGE_GUARD` shard and a cacheable-read cell
to the native damper. **Policy changes are the dominant rollback cause** and
are governed by the first layer below.

## Layer 0 — policy / feature flag (seconds, no redeploy)

The route table (`route-table.ts`, each route's rate cell) is the single
decision table. If a class is mis-mapped (e.g. a read got a `durable`/fail-closed
limiter), the fix is a corrected cell on that route, shipped and reviewed like
any code change. For
an immediate stop without a code change, the per-identity coarse and durable
windows are env-configurable in `wrangler.toml` `[vars]`:
- `ANON_RATE_LIMIT` / `ANON_RATE_LIMIT_WINDOW_SECONDS` — anonymous coarse burst.
- `AUTH_RATE_LIMIT` / `AUTH_RATE_LIMIT_WINDOW_SECONDS` — authenticated high-cost burst.
- `AUTH_DAILY_MESSAGE_QUOTA` — members wrongly refused with `user_quota_exhausted`: raise it; `0`
  lifts this ceiling.
- `AUTH_DAILY_COST_BUDGET_USD` — members wrongly refused with `user_budget_exhausted`: raise it.
  Never set it to `0`, which refuses every platform-paid member.
- `AUTH_TURN_COST_RESERVE_USD` — the same refusal while `daily_usage` is well under the budget
  means turns in flight hold the rest: lower this.
- `ANON_ACCESS_ENABLED = "false"` — hard-global anonymous off (Turnstile + burst +
  budget all stop for anonymous callers; 401 instead of any anonymous service).
  This lever covers ANONYMOUS abuse specifically: it answers every anonymous
  caller 401 but does not close the surface for authenticated users.
- `EDGE_SHOWCASE_MODE` — retired (2026-10-03, #1975): no Worker reads a
  showcase flag anymore, so this whole-surface lever is gone. Layer 1 below is
  the whole-surface answer now. (The variable only ever changed with a release
  through CD, same as every other one here — it was never an instant lever.)


## Layer 1 — Worker platform rollback (instant, minutes)

Redeploy the previous immutable Worker revision through the normal CI/CD path
(`docs/ops/deployment.md`). The edge worker is stateless for the rate-limit
tiers: the native binding is config-driven and the `EDGE_GUARD` DO state is
reclaimed/rebuilt on the fly (a reverted worker that stops writing a window
lets stale shards be reclaimed by `EdgeGuard.alarm`). A Worker-version rollback
reverts BOTH the native-binding usage and the durable limiter wiring at once.

## Layer 2 — downgrade the native binding only (config)

If only the coarse tier misbehaves (over-tight public-read 429s), the `[[ratelimit]]`
binding is a config surface: relax `simple = { limit, period }` (or remove the
binding — the worker then fails the native tier open with an alert) without
touching the durable tier. This is the *one* layer that can be changed without a
redeploy when the environment permits a config-only update.

## Layer 3 — durable-tier fail-closed bypass (code review, not a silent trip)

The durable tier FAILS CLOSED on a limiter outage (AC4): an unmeterable
high-cost turn must not run. A deliberate operator-bypass is a security
decision, not a restart step — it requires a reviewed change to how the
durable guard treats an outage (the limiter kind of the route's cell, or
`guardDurable` in `burst-guard.ts`) plus the documented trade-off, and must be
gated on an owner decision (parent #1004). It is **never** a config flip done
casually.

## Layer 4 — code/base rollback for the durable DO

If a durable regression ships (wrong window, identity-key bug, 503 storm), the
correct move is a Layer 1 Worker rollback of `EDGE_GUARD` + the rate cells
(`route-table.ts`, `rate-policy.ts`) together. `EDGE_GUARD` uses SQLite-backed DO storage; a rollback that stops
writing a window lets the reclaim alarm delete stale shards, so no manual DO
state reset is required in normal operation. If an operator must force-pop
state, the reclaim logic (`edge-guard.ts` `alarm`) is the documented seam.

## Layer 5 — migration / config revert chain

#680 adds no Neon migration. The only deployed-config surfaces it touches are
`wrangler.toml` (`[[ratelimit]]`, `[vars]`) and `infra/src/hardening.ts` (the
zone WAF damper), both reverts of checked-in declarative config — CI-drive the
previous revision. If a future ticket adds a DB-backed meter, its rollback
follows `docs/ops/migrations.md` (revert chain, no automation).

## How to choose a layer

1. **Best-effort wrong (false 429s on reads)** → Layer 0 (relax window / policy)
   or Layer 2 (binding config).
2. **Durable wrong (503s on chat/BYOK/users mutations)** → Layer 1 (Worker
   revision) first; Layer 3 only with owner sign-off.
   A stuck 503 `rate_limit_unavailable` can also come from a missing
   `EDGE_GUARD` binding rather than a limiter outage; operators tell the two
   apart by the `edge_guard_binding_missing` record, which only a missing
   binding writes.
3. **Whole surface down** → Layer 1 (Worker revision rollback). There is no
   instant close-everything env lever anymore: every variable here ships only
   with a release through CD, so a flag was never instant either.
   **Anonymous lockout / anonymous abuse** → Layer 0 `ANON_ACCESS_ENABLED`
   (anonymous callers only; authenticated users are unaffected).
4. **Flood not being damped** → check the zone WAF damper (Layer WAF) before the
   application tiers.

Each action should be recorded (who/what/when/outcome) in the change log the
`docs/ops/README.md` tracks.
