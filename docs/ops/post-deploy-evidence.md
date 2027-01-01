# Post-deploy acceptance evidence (#1695)

Four cards are held open by one thing and nothing else: an acceptance criterion whose only honest
evidence is an **observed deployed outcome**, and no seat that can observe it. Every staging origin
sits behind a Cloudflare Access application, so an unauthenticated verification seat gets a 302 to a
login page, and no automated seat holds a service token. The cards are otherwise proven with
mutation evidence:

| Card | Stalled criterion | What it needs to observe |
|---|---|---|
| [#1596](https://github.com/lifeodyssey/animichi/issues/1596) | AC5, AC6 | the smoke passing with the container application stopped; a browser network log |
| [#1597](https://github.com/lifeodyssey/animichi/issues/1597) | AC3 | the three retired catalog paths answering 404 from the deployed gateway |
| [#1599](https://github.com/lifeodyssey/animichi/issues/1599) | AC4 | the deployed gateway serving the conversation index to a signed-in caller |
| [#1601](https://github.com/lifeodyssey/animichi/issues/1601) | AC4 | a real sign-in adopting the anonymous conversation |

## The decision: the deploy lane publishes the observation

**Chosen: the deploy lane records what it observed and publishes it beside the receipt.** No seat
holds a credential, and the observation travels in one artifact, under one digest, named for the run and
attempt that produced it.

The alternative — a read-only service token scoped to the staging origins — was rejected on three
concrete grounds, not on taste:

1. **A Cloudflare Access service token is not a read credential.** The application fronting
   staging is host-scoped, never path-scoped (`infra/topology-staging-access.test.ts` pins that no
   destination carries a `/`), and behind the door the anonymous tier admits writes with no identity
   at all: `ANONYMOUS_TIER_KINDS` in `workers/api/src/gateway/agent-tier-route.ts` reaches `turn`,
   `transcript` and `stream`, and an anonymous turn is a high-cost write
   (`workers/api/src/identity/anonymous-flow.ts`). The Turnstile gate, the limiter and the budget
   latch behind it are anti-abuse walls, not authorization. Handing a seat that token hands it the
   whole staging surface, which this card's own rule forbids; a read-scoped credential class does not
   exist in the edge today. The token stays where it already is — opened from ESC in the staging job
   alone, which `cd-credentials.test.rb` pins.
2. **No token can produce #1596 AC5.** That criterion asks about a *staging state* — the smoke passing
   with the container application stopped. A seat holding any credential still cannot stop a container
   application; only the lane that owns the environment can enter that state.
3. **The receipt already binds a release to a run.** #1683's receipt is an immutable artifact carrying
   the actual deployed version ids, container application ids and image digests. The evidence composes
   with it rather than inventing a second provenance story: the transcript travels in the same
   artifact, which also carries `observability-canary.json`, the staging observability export's leak
   canary ([`observability-export.md`](./observability-export.md)); the artifact's one digest binds
   its three documents to each other, and the artifact's name (`staging-receipt-<run>-<attempt>`) is
   what the verifier holds the receipt and the transcript to one run and one attempt by.

What the choice costs: the observations happen once per deploy, in the deploy's own environment, and a
criterion can only be settled against the release that deploy published. That is the point of an
observation — it is a record of a particular deploy, not a claim about `main`.

**No criterion of the four defeats this shape.** The two that remain unobserved need a lane and a
credential class, not a different place to stand: #1596 AC6 needs a browser network log, which only a
browser lane in CD can produce, and the authenticated halves of #1597 AC3, #1599 AC4 and #1601 AC4
need an identity the edge can issue that cannot write. Both are this mechanism's `unobservable-here`
with the missing thing named, and both are carried here the day they exist — the catalog already
holds the slot and the recorder refuses to hold a write-capable identity.

## What the artifact contains, and what it deliberately omits

The `staging-receipt-<run>-<attempt>` artifact carries three documents under one digest:
`receipt.json`, `evidence.json`, and `observability-canary.json`, the staging observability export's
leak canary, whose contents and anti-leak guard are documented in
[`observability-export.md`](./observability-export.md). `verify-evidence.mjs` still reads and verifies
only `receipt.json` and `evidence.json`. What `evidence.json` holds:

- `release` — the selected snapshot's artifact id/digest and source SHA, as the controller received it.
- `deployed.edge` — a **platform read-back taken at probe time**: the live Worker script's deployment
  id, version id and `sha-<source>` tag, plus the container application names the selected release
  config declares for this environment. The recorder takes this read itself; it does not copy the
  receipt's.
- `platform.container_applications` — what `wrangler containers list` returned at probe time.
- `platform.before_smoke` — the same read, with its timestamp, taken by
  `record-containers-before-smoke.mjs` in the step immediately before the smoke, because the recorder
  runs after the smoke and its own read says nothing about the state the smoke passed in.
- `smoke` — the receipt's smoke verdict and when it was observed.
- `probes[]` — one entry per catalog probe: the request (method, path, origin, credential class), the
  expectation, and a transcript of the answer: HTTP status, content type, body length, body SHA-256,
  `cf-ray`, duration, and a timestamp. Rejection bodies are small constants from `workers/api/src/`
  and are recorded; a probe left unrecorded under its credential class is recorded as `unobserved`
  with the class named.
- `observed_at`, `controller_run_id`, `controller_run_attempt`.

Deliberately omitted, in every case because a public repository's artifacts are public:

- **Credential values and request/response headers, as values or as object keys.** The recorder
  refuses to publish a document that carries one, and `verify-evidence.mjs` refuses to read one. A
  finding names the path and the rule and never the value, and a credential-shaped KEY is reported
  under `<key>` rather than quoted, so the guard cannot publish what it found a second time.
- **Response bodies that carry user data.** The conversation index is recorded as a shape (a
  top-level JSON array, at most 30 rows) rather than a body.
- **Anything the repository says should be deployed.** Only observations: HTTP answers and platform
  read-backs. A workflow file that says it deploys is not evidence that it did.

## How a seat uses it

The seat holds repository read access and nothing else, and judges from a checkout:

```sh
# The read-only procedure: a token that can read this repository's Actions artifacts and issues.
node .github/scripts/release/verify-evidence.mjs --card 1596 --ac AC5 --fetch latest
node .github/scripts/release/verify-evidence.mjs --card 1596 --fetch latest --no-issue
```

The same judgement runs as a dispatchable lane, but starting it is not a read. `gh workflow run` calls
the [create-workflow-dispatch endpoint](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event),
which needs the `repo` scope on a classic token or
[Actions **write**](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens)
on a fine-grained one. The workflow's `permissions:` bind only the run's own `GITHUB_TOKEN`, never the
caller, so the lane is started by a separately authorized dispatcher, and the run it starts judges with
`contents: read` and `actions: read`:

```sh
# A dispatcher holding Actions write starts the lane; the judging job it starts only reads.
gh workflow run verify-deploy-evidence.yml --ref main -f card=1596 -f ac=AC5
```

`--fetch` is how a seat finds the artifact instead of being handed one: `--fetch <run_id>` reads that
run's own artifact listing — scoped by the API to what the run uploaded, so a named receipt cannot be
missed because the other lanes uploaded past it — while `--fetch latest` names no run and walks the
repository-wide listing to its last page, because that listing carries thousands of artifacts and any
shorter walk reports a published receipt as missing. The seat workflow's ten-minute job timeout bounds
a pathologically long listing, and that reads as a failed run, never as "not published".

The verifier recomputes every probe verdict from the transcript, holds the receipt and the transcript
against each other (same controller run and attempt, same selected snapshot, same live version, probes
taken after the platform read), holds a fetched artifact's `staging-receipt-<run>-<attempt>` name to the
run it was fetched from and to the run and attempt both documents record, and refuses to report a
criterion as satisfied from an artifact whose binding failed.
It exits 0 only when every criterion asked about is satisfied.

## The stalled state, named

An acceptance criterion that cannot be verified used to look exactly like one nobody had verified.
Every criterion in the catalog now resolves to one of five states, and the verifier prints the card's
own checklist beside them:

| State | Meaning | Owner |
|---|---|---|
| `satisfied` | observed, and the observation matches | none |
| `refuted` | observed, and the deployed outcome contradicts the criterion | a bug |
| `inconclusive` | a probe or the container read before the smoke is absent from the artifact, or a probe could not complete | re-run the deploy |
| `not-yet` | a required staging state is not in place (the container application is still deployed) | a decision about staging state |
| `unobservable-here` | the criterion needs a credential class or a lane this mechanism does not have | the decision below |

The verifier also reads the card body and prints a coverage line per card, so a card whose only
unchecked criteria are post-deploy reads "the only thing missing is a deploy observation" while a card
whose remaining evidence is not a deployed observation names those criteria by number. That line counts
the whole card's catalog even when `--ac` narrows the run to one criterion — what is left on a card is
not a fact about the request — while the drift check stays scoped to the criteria the request judges,
so a request for AC5 never fails on AC6. It states coverage, never a development claim: these cards
record their verification in issue comments and leave the boxes unchecked, so an unchecked box is not
evidence that code is missing. The catalog is held against the card too — if the criterion at that
ordinal no longer has the declared test type, the run fails rather than proving something else. Every
checklist line holds its ordinal, so a line whose `**(type)**` declaration is missing or unrecognised is
reported as drift in its own right and never renumbers the criteria after it.

## Where each of the four cards stands

- **#1596 AC5** — carried. The probe is `GET /healthz` on the deployed edge, plus the receipt's smoke
  verdict and two `wrangler containers list` read-backs that bracket the smoke: one taken immediately
  before it and stamped before the receipt observed it, and the recorder's own after it. It resolves
  `not-yet` while either read lists a container application at all, and `inconclusive` when the read
  before the smoke is missing or stamped after it — conservative on purpose: an application retired
  between the smoke and the recorder cannot report the criterion satisfied, and the reason names the
  applications it saw, so a false `not-yet` is diagnosable rather than silent. Retiring or stopping the staging
  container application is the remaining work, and that is a staging-state decision, not an access one.
- **#1596 AC6** — not carried. A browser network log needs a browser lane in CD (the e2e suite already
  knows how to present the Access headers); until that lane exists the criterion is recorded
  `unobservable-here` rather than skipped.
- **#1597 AC3** — half carried. The 404 the criterion names requires an *authenticated* request. An
  unauthenticated one is refused by the gateway itself, before any tier is reached, and the transcript
  records that as a diagnostic. The diagnostic asserts only that the caller is REFUSED — 401 while the
  path is still routed behind identity, the shared 404 once nothing is behind it (#1605) — so it is
  context and never the criterion's evidence, and it can never turn the criterion `refuted`. The
  authenticated half needs the read-scoped identity below.
- **#1599 AC4** — half carried: the unauthenticated 401 is recorded; the signed-in body needs the same
  identity.
- **#1601 AC4** — not carried: a real sign-in is a browser journey with an identity.

**The remaining decision is a credential class, not access.** A signed-in staging identity is the only
credential that can settle #1597 AC3, #1599 AC4's authenticated half and #1601 AC4, and every identity
the edge can issue today is write-capable (it opens turns and adopts sessions). Closing those three
criteria needs a read-scoped token type in the edge, or an owner-run observation recorded against the
same artifact. The catalog already carries the slot (`credential: "identity"`), so the probes light up
the day that class exists; the recorder refuses outright to hold one, so no partially-built change can
hand one to the deploy lane.

## Where the code lives

| Path | What it owns |
|---|---|
| `.github/lib/release/post-deploy-acs.mjs` | the catalog: criterion, probe, credential class, requirement, and the state a verdict resolves to |
| `.github/lib/release/evidence.mjs` | the transcript shape, the response matcher, and the credential guard's two rules |
| `.github/lib/release/card-criteria.mjs` | the card's checklist, the catalog drift check, and the at-a-glance line |
| `.github/lib/release/container-applications.mjs` | the one `wrangler containers list` read both container reads use |
| `.github/scripts/release/record-containers-before-smoke.mjs` | the container read taken immediately before the smoke |
| `.github/scripts/release/record-evidence.mjs` | the deploy lane's recorder; refuses half a service token, a loopback origin, an identity, and any document carrying a credential |
| `.github/scripts/release/verify-evidence.mjs` | the seat's verifier: guard, binding checks, recomputed verdicts, triage |
| `.github/workflows/verify-deploy-evidence.yml` | the dispatchable lane: started by a dispatcher with Actions write, judged by a read-only job |
| `.github/test/post-deploy-evidence*.test.rb` | the end-to-end runs, the seat's lookups and scoping, the refusals, and the mutations |

## Structured catalog telemetry (media, origin, launch slots, settlement, rate-limit)

The catalog and edge Workers emit five single-line JSON events through `console.log`/`console.warn`,
which the Cloudflare-native OTLP log export delivers to Logfire as `kind = 'log'` records the sentinel
collector queries with `json_get_str`/`json_get_int`/`json_get_bool` on the message. The field names
below ARE the contract: the collector parses them byte-for-byte, so renaming one is a cross-repository
change, never a refactor. Every event is emitted exactly once per logical occurrence, and the emission
is failure-isolated — a throwing or dropped transport can never corrupt a media response, a database
commit or a snapshot activation (the settlement drivers swallow their own verification failures rather
than fabricate a line).

**Redaction applies to all five events.** They exclude request headers, URLs, query strings,
image paths, work titles, prompts, emails, SQL parameters, cookies, tokens, DSNs, application user identifiers
and point IDs. Only manual launch events identify an operator by GitHub actor and workflow run ID. Pipeline identifiers include `daily-YYYY-MM-DD`, `launch-YYYY-MM-DD-<slot>`
(slot `a`, `b` or `c`, optional `-rN` for attempts from two onward), `canary-YYYY-MM-DD`,
`import-YYYY-MM-DD` and `snap-<run>-<nonce>`. Only launch failures can identify a work, using
a numeric ID from the fixed manifest. The operational warnings `media_origin_photo_refused`,
`media_r2_object_refused` and `media_unavailable` carry point IDs for triage and fall outside
this contract.

### `media_read` — one per valid logical image read in the catalog Worker

Emitted inside `serveImage` only once the read is a *valid logical read* — an enabled point whose
stored image resolves to an origin URL — never for edge hits, docs assets, invalid input or disabled
points. Fields: `env` (`production`/`staging`), `plan` (`h160`/`h360`), `hit` (true only when the
initial R2 read returned valid verified bytes), `miss` (`!hit`; a coalesced waiter therefore reports
`miss: true, hit: false` even when the winner's fill serves it), `coalesced` (the read waited on
another instance's lease), `pull_started` (only the lease winner that initiated the upstream pull),
`refused`/`expected` (a refusal by ceiling or policy, expected for the thumb-pool exhaustion window
and the known-gone negative cache), `placeholder` (the built-in raster placeholder answered),
`bad_body` (R2 or upstream bytes failed size/magic/header/EOF verification), `cold_start` (true on
the isolate's first `media_read`, false thereafter).

### `media_origin` — one per Fly egress origin pull attempt

Fields: `env`, `plan`, `relayed` (true ONLY when the egress answered with its own `relayed-upstream`
marker — a local ceiling refusal never counts as upstream traffic), `status` (the HTTP status, or `0`
on network failure), `refused`/`expected` (the thumb pool's `detail: "unavailable"` ceiling
exhaustion and the upstream's relayed 404/410 are the expected refusals; relayed 403/429 — what the
collector reads as `upstream_denied` — and every other egress refusal are unexpected).

### `catalog_launch_slot` — one decision per launch slot

Production emits one line per scheduled slot or manual command, including pre-database
day, start-time and attempt-limit refusals. The HTTP handler discards the free-text reason.
`requestedBy` and `workflowRunId` are null for cron. Manual events carry the validated actor
and optional workflow run ID (null when absent). Match these to the approved workflow run.
The event's `reason` is a fixed code. Other hourly ticks
stay quiet. Filter by `env`, `utcDay`, `batch` (A/B/C), `source` (cron/manual) and `attempt`.
`attempt` is a positive safe integer, normally 1 or 2. It is null for malformed, non-positive
or unsafe values rejected as `attempt_invalid`. A valid number above the limit remains visible
on `manual_attempt_limit`. An early first attempt retains 1 on `attempt_invalid`.
The `runId` can name the requested claim even when it lost. A publication replay names the
persisted C run. The field is null when no key was available.

| `outcome` | `reason` | When to expect it |
| --- | --- | --- |
| `executed` or `publish_only` | null | Successful batch or successful publication replay |
| `skipped` | `already_claimed`, `nothing_missing`, `publish_already_active` | Both cron and manual. These are safe to ignore. |
| `skipped` | `late_delivery`, `cross_day_delivery` | Cron outside the delivery window |
| `skipped` for cron, `refused` for manual | `prior_batch_incomplete`, `daily_attempt_budget_insufficient` | A prerequisite or the preflight budget check stopped the batch |
| `refused` | `utc_day_mismatch`, `attempt_invalid`, `attempt_not_next`, `manual_attempt_limit`, `prior_attempt_running`, `already_complete`, `manual_not_production`, `manual_not_launch_mode` | Manual command rejected |
| `refused` | `no_final_run` | No persisted C run to publish |
| `failed` | `deadline`, `daily_attempt_budget`, `distinct_admission_denied`, `egress_ceiling`, `egress_refused`, `work_failures` | Execution stopped or a work failed |
| `failed` | `no_snapshot_store`, `publish_invalid`, `unexpected_error` | Publication or infrastructure failure |

- `missing`, `skipped` and `verifiedWorks` describe the initial scan. The first and last are
  null before verification. `attempted`, `ingested`, `failed`, `durationMs` and `reclaimed`
  describe execution. Each `failedWorks` entry contains only `bangumiId`, `stage` and `reasonCode`.
- Check `budgetRemaining` after `daily_attempt_budget_insufficient`. A `daily_attempt_budget`
  failure means the ledger denied a per-work reservation after the claim.
  Group failures and refusals by UTC day and batch in Logfire. A slot decision alone cannot
  prove a commit or activation. Use the settlement evidence below.

### `catalog_settlement` — one summary per settled run

Emitted by cron and admin canary, full-ingest or launch-slot when a real candidate scan executed.
`scanned: true` is only ever the truth of a genuine scan, so a reused complete row, a lost claim or a
denied cron emits nothing — and a pass that resolves to no slot at all (`NO_BATCH`) has no settlement
either, because nothing could have run. The ONE scanless pass that still settles is the fresh-activation
retry: a same-day pass that reused the complete run row yet ACTIVATED the snapshot fresh (`publishedFresh`).
It reports `attempted: 0` (the retry ingested nothing), derives `due` from the run row's published works so
`committedWorks === due` holds exactly, and reads `scanned: false` — except the empty completed run
(`due: 0`), where `scanned: true` is the truth of the genuine empty scan that produced the row. Fields: `env`, `kind`
(`daily`/`first_fill`/`import`/`canary` — the canary can never satisfy any other kind), `runId`,
`utcDay`, `batch` (UPPERCASE `A`/`B`/`C` for `first_fill` only, null otherwise), `due` (works due at
scan time; the launch batches report the works verified missing), `attempted` (works the attempt
started, excluding the never-started `exhausted` stop), `committedWorks`/`points`/`provenance`,
`snapshotWorks`/`snapshotPoints`/`snapshotProvenance` (number or null — the second count scope
below), `failures` (the durable run ledger's entries), `scanned`, `activated`, `imported`,
`snapshotId`, `sourceRunId`, `durationMs`.

**Truthfulness of the counts.** Nothing trusts the run's memory: the counts are read back from the
database after the commit, and the activation from the live pointer plus the active snapshot's own
manifest. A rolled-back transaction reports zeros; a real update that leaves table totals unchanged
still reports its real counts. There are TWO count scopes, and they never mix:

- **Run scope** — `committedWorks`/`points`/`provenance` are ALWAYS this run's own post-commit
  readback: a `daily` run counts only the works its scan selected (so `committedWorks === due` holds
  even when the catalog already carries pre-existing rows), and a `first_fill` batch verifies
  against the publish-VERIFIED subset of its fixed seven — the works passing the merged launch
  verification at scan time — so a clean batch reads `committedWorks: 7` while a batch whose work
  merged away behind another's point, or whose commit never landed, reads the lower truth and never
  the fixed seven. A `canary` counts its own probe works. Only batch C can carry `activated: true`
  with `sourceRunId` equal to its own run id — batches A and B never publish, so theirs read
  `activated: false`.
- **Snapshot scope** — `snapshotWorks`/`snapshotPoints`/`snapshotProvenance` are the ACTIVATED
  SNAPSHOT's totals: on production (`daily` and `first_fill` batch C, when `activated === true`) the
  live active manifest's exported counts; on staging `import` (when `imported === true`) the
  imported catalog's post-commit whole-table totals — which is exactly the same snapshot committed
  row-for-row, so the collector's `shadowMatches` compares production `snapshot*` against staging
  `snapshot*`/`committed` and they are equal by construction when the shadow is healthy. Everywhere
  else — a run that did not activate, a batch that cannot publish, a canary (ingest-only, no store
  threaded), an invalid import — all three are null, never a guess.
- A launch slot emits a settlement ONLY when it executed: the atomic claim won and the batch ran
  (the scan is the pass's own, bound to the day+slot run id), or batch C fired a publish retry over
  an already-whole fill (bound to the real committed batch-C run id). Every non-executing pass — a
  lost claim, a batch gated on an incomplete prior batch, a filled batch on a later day — emits NO
  settlement at all: a day that never ran has no evidence to verify, and a scan bound to a run the
  pass never executed would falsify the real attempt's line.
- An `import` that validates or activates nothing settles with `imported: false`, zero counts, null
  snapshot scope and one failure; its `runId` keys to the UTC day (`import-YYYY-MM-DD`), which is
  what the collector's `(env, kind, utcDay, runId)` deduplication keys on.

### `edge_gateway_request` — the completion record's `rate_limit_triggered`

The edge completion record carries `request_id` alongside its other fields — the correlation key is
one of the identifiers the contract itself declares, so it is inside the redaction guarantee's
allowlist exactly like a settlement's run id — and `rate_limit_triggered: boolean`: true ONLY when
the edge's own burst limiter wrote the answer — the typed `rate_limited` 429 only `rateLimitedResponse`
constructs — and false for every other completion, including upstream quota 429s the gateway merely
forwarded, so the collector's `unclassified_429` count carries no false positives. The verdict is an
unforgeable construction-site marker: `rateLimitedResponse` alone enters the response into an internal
`WeakSet` of minted rate-limited responses (a construction-site witness, never a body property),
gateway wrappers that re-envelope a response (`withAnonymousCookie`, the HEAD body strip, the turn
re-stamp) propagate the mark to their copy, and the record reads membership synchronously — zero
clone, zero allocation, and the body the client receives is never touched at all. The marker proves
the edge's own enforcement and nothing else: an upstream 429 echoing the exact same envelope is
still not the edge's enforcement, because no body shape can mint the mark, and a response that
never passed through `rateLimitedResponse` — however shaped — reads false.

### Staging/production verification checklist

1. `workers/catalog/wrangler.toml` — both deployed environments export logs with
   `head_sampling_rate = 1`, `persist = true`, `invocation_logs = false` and
   `redact_query_string = true` to their own Logfire destinations
   (`animichi-staging-logfire-logs` / `animichi-prod-logfire-logs`); the staging `:37` hourly drain
   cron is untouched.
2. After a deploy, one real read of a cached image in each environment yields exactly one
   `media_read` with `hit: true` and no `media_origin`; the first read of an uncached point yields
   one `media_read` with `miss: true, pull_started: true` plus exactly one `media_origin`.
3. After the production daily run settles, exactly one `catalog_settlement` with `kind: "daily"`
   carries `scanned: true` and, once published, `activated: true` with `sourceRunId === runId`, its
   run-scoped counts matching the scan and its `snapshot*` fields matching the active manifest;
   after the staging import, one `kind: "import"` line carries `imported: true` with its counts and
   `snapshot*` fields equal to the production line's snapshot scope.
4. Check all five structured events for point IDs, titles, paths, URLs, tokens and application user identifiers.
   Verify that work IDs appear only in `catalog_launch_slot.failedWorks` and match the fixed manifest.
   Exclude the operational warnings listed in the redaction note above.
5. A blocked burst on the edge yields `rate_limit_triggered: true`; an upstream quota verdict the
   gateway forwards (429 with a `quota_*` envelope) yields `rate_limit_triggered: false`.
