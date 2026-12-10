# Workers Observability → Logfire export (staging)

How staging's Worker traces and logs reach Logfire over OTLP, how the channel is
turned on and off, how its one credential rotates, and how every exporting deploy
proves the pipeline carries a control marker without leaking request-bound values.
Companion to [`secrets.md`](./secrets.md) (the `LOGFIRE_TOKEN` inventory row) and
[`deployment.md`](./deployment.md) (the CD runbook this export rides on).

## The channel

Workers Observability is on for all five Workers — `api`, `catalog`, `users`,
`migrator`, `web` — with traces and logs persisted in the platform. Staging
additionally exports both signals to Logfire (US region) through two
account-level destinations:

| Destination | Dataset | Receiver |
|---|---|---|
| `animichi-staging-logfire-traces` | `opentelemetry-traces` | `https://logfire-us.pydantic.dev/v1/traces` |
| `animichi-staging-logfire-logs` | `opentelemetry-logs` | `https://logfire-us.pydantic.dev/v1/logs` |

The destinations are created and credentialled by CD, never by hand: on every
staging `pulumi up` the `infra/database-access` program upserts both
(`infra/database-access/logfire-export.ts`, active because the staging stack sets
`logfireExportEnabled: true` with region `us`), because that program already reads
the Logfire write token as secret config and nothing else in delivery may
(`cd.yml` names no runtime secret). Each Worker's wrangler config names the
destinations in its staging `observability` block, and `env.production` keeps the
plain block: no destinations, no export. Staging exports today; production exports
only after staging's leak canary has passed and the owner has judged what the
export carries.

Staging's exported block also sets `redact_query_string = true` and turns the
per-invocation log entries off, so what leaves the platform is the request route,
not the query string.

## Turning it off (every way leaves the site up)

- **In the platform:** Cloudflare dashboard → Workers & Observability →
  Observability → Destinations → the destination → set `enabled` to `false`.
  Disabled, not deleted: Cloudflare stops delivering, the site is uninterrupted,
  and re-enabling needs no new token. This is the emergency switch — it stops the
  export without a deploy.
- **In the repository:** delete the `destinations` lines from the staging
  `observability` blocks of the five wrangler configs and let CD redeploy. The
  destinations stay in the account, unused.
- **In the stack:** set the staging stack's `logfireExportEnabled` to `false` and
  the next `pulumi up` declares nothing — but this only stops CD from *managing*
  the destinations; they keep exporting until one of the two ways above disables
  them.

## The credential and its rotation

The Logfire write token lives in Pulumi ESC as `LOGFIRE_TOKEN` (`pulumiConfig` of
the staging ESC environment), read as ciphertext by
`infra/database-access/logfire-export.ts` (`config.requireSecret`). It never
reaches `cd.yml`, a step `env:` block, or process arguments, and nothing of it
reaches Pulumi state: the destination components take no input and record only
Cloudflare's slug.

Rotation is therefore ESC-only: overwrite `LOGFIRE_TOKEN` in the staging ESC
environment. The next CD `pulumi up` PATCHes each destination with the new
`Authorization` header (`replaceHeaders: true` in
`infra/database-access/observability-destinations.ts`, so the new header replaces
the old one rather than joining it). No dashboard step exists, and there is no
second reader to re-key.

## Security notes

- **Cloudflare holds a copy of the write token.** Each destination's configuration
  stores the `Authorization` header value, and it is Cloudflare that presents it
  to Logfire on every export.
- **Read-only access may be enough to read the headers back.** Cloudflare's
  list-destinations API documents that its response carries each destination's
  `headers`, and the endpoint is available to read-only permission sets
  (`Workers Observability Read`, `Observability Read`,
  `Workers Metadata Read-Only`); whether the header values are masked in that
  response is not stated in the documentation. Treat any token holding those
  permissions as holding the write token, and scope accordingly.

## The staging leak canary

Every staging deploy that exports sends two probes carrying single-use,
recognizable marker values through the deployed edge (cd.yml's `stage` job,
`Send staging observability leak canary` →
`.github/scripts/release/run-observability-canary.mjs`, right after catalog's
first-request probe):

1. `healthz-query-turnstile` — `GET /healthz?email=canary-<id>@example.com` with a
   `cf-turnstile-response` marker header; expects `200`.
2. `chat-byok-refusal` — `POST /v1/chat` with a fake `x-byok-key`
   (`sk-canary-<id>`) and `x-byok-base-url` (`https://canary-<id>.invalid/v1`);
   expects `401`/`403`, the refusal the fake key must get. The probe never sends
   a Turnstile token, so it cannot spend a `siteverify` request
   (`workers/api/src/protect/turnstile.ts`).

Both probes also carry `animichi-canary-<id>` as their User-Agent — the same
string as the positive control marker below.

`observability-canary.json` travels in the staging receipt artifact beside
`receipt.json` and `evidence.json`, and holds ONLY what the grep needs:
`canary_id` (`<run>-<attempt>-<hex>`), the `control_marker`
(`animichi-canary-<id>`), and each probe's name, method, route, expected and
observed status, `cf_ray`, duration and `marker_kinds` (the request surface each
marker traveled on). It never carries a header value, a query string or a
credential; the recorder's guard (`assertSafeCanaryDocument`, reusing
`evidence.mjs`'s credential rules) refuses to write rather than record one.

**The check, after the deploy:** open the staging project in Logfire and grep.

- The `control_marker` value `animichi-canary-<id>` MUST appear — its absence
  means the export is down.
- None of the four marker values (`canary-<id>@example.com`,
  `turnstile-canary-<id>`, `sk-canary-<id>`, `canary-<id>.invalid`) may appear —
  a hit means the export is leaking request-bound values, and the switches in
  "Turning it off" are the response.
