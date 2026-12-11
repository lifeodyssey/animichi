/**
 * Scheduled-ingestion configuration (S0-v2 D4 + #1016 per-env schedules).
 *
 * Lives in its own module, NOT as exports of the Worker entry (`src/index.ts`):
 * workerd rejects primitive named exports from the entry module at boot
 * ("Incorrect type for map entry 'SEED_CRON'"), so scheduling constants are
 * imported here and re-exported from nowhere. Keep the strings in sync with
 * the `[triggers]` cron lists in wrangler.toml.
 *
 * Production owns upstream ingest and staging owns snapshot import. Issue
 * #1229 adds a separate durable-intent drain allowed in both deployed
 * environments; ENVIRONMENT guards still fail closed on wrong routing.
 */

/** Daily seed pass — pre-populate the catalog from the checked-in work list. */
export const SEED_CRON = "0 4 * * *";
/** Hourly TTL refresh — re-ingest the stalest raw works, capped per run. */
export const TTL_REFRESH_CRON = "17 * * * *";
/** TTL refresh batch cap — one run never ingests more works than this. */
export const TTL_BATCH_CAP = 5;

/** Hourly staging drain — execute request-parked ingest outside request scope. */
export const PENDING_DRAIN_CRON = "37 * * * *";
export const PENDING_DRAIN_BATCH_CAP = 5;

/** Daily discovery + ingest — one durable production run per UTC day. */
export const DAILY_DISCOVER_CRON = "0 6 * * *";

/**
 * Daily run work cap — one run never ingests more works than this.
 *
 * It is a cap like the hourly ones because it spends the SAME egress the
 * hourly passes do: the daily run fires at 06:00, production's hourly event at
 * :17 drains parked work and refreshes stale work on one budget, and staging's
 * drain at :37 signs into the same egress. The upstream ceiling
 * (`apps/anitabi-egress`) holds any rolling 60 minutes (inclusive of both
 * endpoints) to 100 REQUESTS. `test/repo-config/anitabi-egress-ceiling.test.rb`
 * reads `wrangler.toml`, derives the per-work egress cost from the scheduled
 * ingest paths, and refuses any cap, cron, or extra egress call whose worst
 * rolling 60-minute window exceeds 100 requests (#1809); `35` leaves headroom
 * beneath the ceiling (worst window 05:17..06:17 UTC = 60 works x 1 req/work =
 * 60/100).
 */
export const DAILY_WORK_CAP = 35;

/** Daily staging snapshot import (#1016). */
export const DAILY_IMPORT_CRON = "0 3 * * *";

/**
 * Every cron pass's deadline. A scheduled invocation has 15 minutes of wall
 * time on Cloudflare; when this signal fires, the upstream requests in flight
 * are aborted and no further work starts, leaving the pass one minute to finish
 * the database writes already under way, record its outcome, log its completion
 * line and give its connection back, instead of being cut off mid-write.
 */
export const CRON_PASS_DEADLINE_MS = 14 * 60 * 1000;
