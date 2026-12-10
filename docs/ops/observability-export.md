# Workers Observability → Logfire export

How staging's and production's Worker traces and logs reach Logfire over OTLP,
how the channel is turned on and off, how each environment's one credential
rotates, and how every exporting staging deploy proves the pipeline carries a
control marker without leaking request-bound values.
Companion to [`secrets.md`](./secrets.md) (the `LOGFIRE_TOKEN` inventory row) and
[`deployment.md`](./deployment.md) (the CD runbook this export rides on).

## The channel

Workers Observability is on for all five Workers — `api`, `catalog`, `users`,
`migrator`, `web` — with traces and logs persisted in the platform. Both deployed
rings additionally export both signals to Logfire (US region) through four
account-level destinations, two per ring:

| Destination | Dataset | Receiver |
|---|---|---|
| `animichi-staging-logfire-traces` | `opentelemetry-traces` | `https://logfire-us.pydantic.dev/v1/traces` |
| `animichi-staging-logfire-logs` | `opentelemetry-logs` | `https://logfire-us.pydantic.dev/v1/logs` |
| `animichi-prod-logfire-traces` | `opentelemetry-traces` | `https://logfire-us.pydantic.dev/v1/traces` |
| `animichi-prod-logfire-logs` | `opentelemetry-logs` | `https://logfire-us.pydantic.dev/v1/logs` |

The destinations are created and credentialled by CD, never by hand: on every
`pulumi up` of either `infra/database-access` stack the program upserts that
stack's pair (`infra/database-access/logfire-export.ts`, active because both the
staging and the prod stack set `logfireExportEnabled: true` with region `us`),
because that program already reads the Logfire write token as secret config and
nothing else in delivery may (`cd.yml` names no runtime secret). Each Worker's
wrangler config names the destinations in the matching ring's `observability`
block — `env.staging` names the staging pair, `env.production` the prod pair —
and the top-level `default` block stays plain: no destinations, no export.

Both rings export at full sampling (`head_sampling_rate = 1`, a permanent owner
decision) and set `redact_query_string = true`; the exported blocks also turn the
per-invocation log entries off (`invocation_logs = false`), so what leaves the
platform is the request route, not the query string.

## Turning it off (every way leaves the site up)

- **In the platform:** Cloudflare dashboard → Workers & Observability →
  Observability → Destinations → the destination → set `enabled` to `false`.
  Disabled, not deleted: Cloudflare stops delivering, the site is uninterrupted,
  and re-enabling needs no new token. This is the emergency switch — it stops the
  export without a deploy, per destination, so one ring can be silenced without
  touching the other. Note that while `logfireExportEnabled: true` stays set in
  `infra/database-access/Pulumi.<stack>.yaml`, the next CD `pulumi up`
  reconciles the destination to `enabled: true`
  (`infra/database-access/observability-destinations.ts`), so to keep a
  destination disabled across subsequent deploys, also flip
  `logfireExportEnabled` to `false` in the stack (or remove the `destinations`
  lines from the wrangler configs) before the next release.
- **In the repository:** delete the `destinations` lines from the ring's
  `observability` blocks of the five wrangler configs and let CD redeploy. The
  destinations stay in the account, unused.
- **In the stack:** set the stack's `logfireExportEnabled` to `false` and
  the next `pulumi up` declares nothing — but this only stops CD from *managing*
  the destinations; they keep exporting until one of the two ways above disables
  them.

## The credential and its rotation

The Logfire write token lives in Pulumi ESC as `LOGFIRE_TOKEN`, one per
environment — `pulumiConfig` of the `animichi/staging` ESC environment (Logfire
project `animichi-staging`) feeds the staging stack's destinations, and
`animichi/prod` (Logfire project `animichi-prod`) feeds the prod
stack's — read as ciphertext by
`infra/database-access/logfire-export.ts` (`config.requireSecret`). It never
reaches `cd.yml`, a step `env:` block, or process arguments, and nothing of it
reaches Pulumi state: the destination components take no input and record only
Cloudflare's slug.

Rotation is therefore ESC-only: overwrite `LOGFIRE_TOKEN` in that ring's ESC
environment. The next CD `pulumi up` of the ring's stack PATCHes each of its
destinations with the new `Authorization` header (`replaceHeaders: true` in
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

The canary is a staging control only: production has no CD canary step; its
export is verified post-cutover once the production release and domain cutover
are live.

Every staging deploy that exports sends two probes carrying single-use,
recognizable marker values through the deployed edge (cd.yml's `stage` job,
`Send staging observability leak canary` →
`.github/scripts/release/run-observability-canary.mjs`, right after catalog's
first-request probe):

1. `healthz-query-turnstile` — `GET /healthz?email=canary-<id>@example.com` with a
   `cf-turnstile-response` marker header; expects `200`.
2. `chat-byok-ingress` — `POST /v1/chat` with a fake `x-byok-key`
   (`sk-canary-<id>`) and `x-byok-base-url` (`https://canary-<id>.invalid/v1`);
   expects `401`/`403`. This probe is ingress-only by design: the staging
   deploy channel holds no writable user Bearer token, and it sends no
   Turnstile token (which would be spent at `siteverify`,
   `workers/api/src/protect/turnstile.ts`), so the anonymous Turnstile gate
   refuses the turn locally — and a local `401`/`403` still triggers the
   Cloudflare fetch span and the gateway's structured logs, so the probe has
   all the telemetry it needs to show the export never carries the BYOK
   headers out.

Each probe carries its own positive control as its User-Agent —
`animichi-canary-<id>-healthz` and `animichi-canary-<id>-chat`, two spellings
of one shared prefix — so one probe arriving can never be read as both, and
each probe records the gateway's `x-request-id` for its request (a random
UUID minted per request, `workers/api/src/gateway/request-id.ts`), the one
value that request's structured logs are stamped with — so the logs half of
the export is checked per probe too, not inferred from the traces.

`observability-canary.json` travels in the staging receipt artifact beside
`receipt.json` and `evidence.json`, and holds ONLY what the grep needs. The
document carries `format` (currently `1`), `environment` (`staging`),
`canary_id` (`<run>-<attempt>-<hex>`), `control_marker` (the shared prefix
`animichi-canary-<id>`), and `observed_at`; each probe's record carries its
`name`, `control_marker` (that probe's own User-Agent), `method`, `path`,
`expected_statuses`, `status`, `cf_ray`, `request_id`, `duration_ms`, and
`marker_kinds` (the request surface each marker traveled on). It never carries
a header value, a query string or a credential; the recorder's guard
(`assertSafeCanaryDocument`, reusing `evidence.mjs`'s credential rules)
refuses to write rather than record one.

**The check, after the deploy:** open the staging project in Logfire and grep.
First all four arrivals, then the four absences.

- Both probes' `control_marker` values — `animichi-canary-<id>-healthz` and
  `animichi-canary-<id>-chat` — MUST appear in the **traces**. Both missing
  means the export is down; one missing means that probe's span was lost on
  the way, which a grep for only the shared prefix would have read as a pass.
- Both probes' `request_id` values (each is in the probe's record in
  `observability-canary.json`) MUST appear in the **logs** — the request ID
  is what the gateway's structured records
  (`workers/api/src/gateway/request-record.ts`) are stamped with, so a
  missing one means the logs half of the export dropped that probe, which the
  traces half alone would never show.

Only once all four arrived: none of the four marker values
(`canary-<id>@example.com`, `turnstile-canary-<id>`, `sk-canary-<id>`,
`canary-<id>.invalid`) may appear — a hit means the export is leaking
request-bound values, and the switches in "Turning it off" are the response.
