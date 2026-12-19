# e2e — AGENTS.md

Playwright browser coverage for `apps/web`, the only browser surface left after issue #537
retired the legacy `frontend/` package. The suite exercises the branded 404, the chat flows, and
the Neon Auth login. Root guide: `../AGENTS.md`.

## Commands (from repo root)

- `make dev-local` — start the web app. **Not a prerequisite for the suite**: every
  transport is stubbed via `page.route`, so E2E runs with just the web app up (auth E2E needs no
  Supabase — AUTH-2 #950 cut the local-login path over to Neon Auth).
- `make e2e-setup` — install E2E deps + the Chromium binary and check the web app; it no longer
  starts Supabase or the email function.
- `make e2e` — run the complete Playwright suite against an app you started.
- From `e2e/`: `pnpm test` · `pnpm run test:headed` · `pnpm run test:web`.

`pnpm test` is the CI browser lane, not the whole suite: it runs its hermetic Node-runner
specifications first (`lane-port.test.ts` — the port derivation is a specification, not a comment —
`helpers/neon-auth-origin.test.ts` — the Neon Auth origin is resolved by one rule, not two — and
`reporters/no-skipped-tests.test.ts` — the no-skip rule's verdict, driven with the facts it reads —
`live-login-env.test.ts` — the live lane's own argv, executed so that `.env.test` loading is
measured rather than grepped — and `fixtures/chat-stream.test.ts` — the recordings the fixture
serves, held to the session id `responseChunks` always writes (#1903)),
then builds `apps/web`, serves
the emitted Worker with `wrangler dev` on **this checkout's own port** itself (`playwright.config.ts`
`webServer`, opt-in through `E2E_SERVE_EMITTED_WORKER=1`) and runs the twenty-seven specs the lane
owns — `web-404`, `web-maplibre-canary`, `web-chat-anonymous`, `web-chat-clarify-pick`,
`web-chat-column`, `web-chat-error-states`, `web-chat-save-login-wall`, `web-chat-selection`,
`web-chat-settings-return`, `web-hero-query`, `web-my-routes`, `web-my-routes-deadline`,
`web-my-routes-retry-after-deadline`, `web-state-ownership`, `web-a11y-axe`,
`web-a11y-focus-ring`, `web-a11y-keyboard`, `web-a11y-states`, `web-route-sign-in`, `web-route-itinerary`,
`web-route-map`, `web-page-language`, `web-cwv`, `web-legal`, `web-mascot-corner`, `web-runtime-config`, `web-splash` — with
`--grep-invert @perf-mobile-cold`, so the timed cold-start cases stay in `test:perf-mobile-cold`; the promotion
gate forbids timing asserts, and a runner's CPU is not a budget.
`test/repo-config/e2e-spec-coverage.test.rb` fails whenever a committed `*.spec.ts` is named by no
script the gate runs, and pins that `--grep-invert` too: every other spec is named in one of the
tables in `test/repo-config/e2e_lane_exclusions.rb`, which the contract reads — `EXEMPT` for the
deliberate ones (the opt-in `visual` project, the MCP `seed` scaffold, the credentialed Neon
login, whose own lane is `pnpm --filter animichi-e2e run test:login`) and `KNOWN_FAILING` for
those whose assertions do not hold yet (`web-map-spike` — #1570 — the last of five that #1702
found never running; #1721, #1722, #1723 and #1724 repaired theirs into the lane), each with its
failing
case, line, and the card that owns its repair in the `#N owns the repair` clause the contract
matches. A `KNOWN_FAILING` reason without that clause fails the contract, so parking a broken
spec out of the lane always names a repair card; whether that card exists or is still open is not
checked, because that means calling GitHub and this contract stays offline. Naming it in a table
is what keeps an unrun spec visible instead of reading as green.
After the emitted-Worker specifications, the same `test` command runs the native browser lane
(the `api` package's `test:native-browser`). It starts disposable Postgres, bundles the actual native
SessionAgent with Wrangler, and serves the real web app through Vite’s same-origin proxy.
Chromium verifies leaving a running tool and returning through SDK GET resume, one admission /
one quota reservation, and a real network heartbeat across controlled browser time. Only the
external provider/catalog and Turnstile boundaries are scripted. This local evidence does not
replace deployed lifetime or APAC latency acceptance.

It needs nothing running beforehand; every other script targets `:3000` (or whatever
`E2E_WEB_BASE_URL` names) and does need one.

### The lane's port (#1692)

The port was the constant `8799`. That value is machine-global while this repository is worked in
dozens of checkouts at once, and nothing arbitrated it: a collision at *startup* failed loudly, but a
collision *mid-run* took the port away from a lane whose server Playwright had already accepted, and
its specs failed with Chromium's `ERR_CONNECTION_REFUSED` raised inside a test body — naming neither
the port nor the process. `lane-port.ts` derives the port from the checkout asking: its ordinal in
`git worktree list`, one machine-global listing. The main checkout is index 0 — a lone clone, and
what CI checks out — so that one keeps the documented `:8799`, and the n-th linked worktree takes
`8799 + n`. Distinct checkouts are distinct ordinals, which are distinct ports **by construction**:
there is no hash here, so there is no collision probability to reason about, and no pair of
checkouts that happens to be stuck on the same port for ever. Two details make that argument hold
rather than merely sound: the linked worktrees are **sorted** before they are numbered, because git
promises no order for them and an ordinal that varied between two readers of one set would
reintroduce exactly what a hash costs; and the runner **re-exports the port it claimed**
(`E2E_CLAIMED_WORKER_PORT`), because a worker is a fresh process that re-requires this config *after*
the server has bound — a worktree added while the lane builds would otherwise move the port out from
under it. `E2E_EMITTED_WORKER_PORT` pins the port where an operator wants a specific one; a value
that is set but is not a port is refused rather than ignored, and a checkout git cannot place falls
back to `:8799` rather than to a guess.

`lane-port-check.ts` refuses the run **while the config loads**, which is deliberate: Playwright
checks `webServer.url` itself before it runs the server command, and answers a taken port with a
message that names no process and advises `reuseExistingServer: true` — attaching to another
checkout's server, the very bug this removes. The claim is earlier than that check, and only the
*runner* makes it: the workers re-require the config once the server is up, for which the port is
legitimately taken. Killing `wrangler` orphans its `workerd` child, which keeps the port bound — and
killing the orphan alone does not help while its `wrangler` supervisor is alive, because that
respawns one; the supervisor is the process to kill. A stranded listener is named by port and by
process, `kill <pid>` is given as the remedy, and `reuseExistingServer` never is. The one window
left open — something taking the port between the claim and the bind, a build later — is closed
loudly by wrangler's own `Address already in use`, which also stops the lane at startup.

Wrangler's **inspector** is the second machine-global port in this lane, and the one the concurrent
run in #1692 AC1 found: two lanes can each own their serving port and still fight over `:9229`, with
the loser's server exiting before a spec runs. The server command passes `--inspector-port 0`, so the
OS assigns one per lane — the same recipe `packages/agent`'s integration harness uses.


`pnpm run test:login` is the **live login lane**, kept out of `test` because its inputs are
different in kind: it serves the emitted Worker pointed at a real Neon Auth branch
(`NEON_AUTH_BASE_URL`, the staging branch `workers/api/wrangler.toml` verifies) and drives the
real password sign-in and `/auth/callback` redeem. Credentials come from a repo-root `.env.test`
(Path A, `docs/ops/auth-migration-neon.md` §4), which the lane's own interpreter loads:

```
E2E_SERVE_EMITTED_WORKER=1 node --env-file-if-exists=../.env.test \
  node_modules/@playwright/test/cli.js test web-neon-login.spec.ts
```

Two shapes in that command are deliberate, and `live-login-env.test.ts` is what keeps them honest
(#1813). The flag rides the **lane**, not `playwright.config.ts`: a config-level load would repoint
the Neon Auth origin for every lane, hermetic ones included, and no CI run could observe that blast
radius because no `.env.test` exists there by construction. And Playwright is named as a **file**
(`@playwright/test`'s CLI) rather than as the `playwright` in `node_modules/.bin`, which is a shell
shim that `node` cannot execute. `if-exists` and not `--env-file`: the file is an operator's
convenience, never a prerequisite, so a machine without one runs exactly as every lane did before.
**PR CI cannot run it and says so:** no
pull-request job may hold a credential (`.github/test/workflow-credentials.test.rb` rejects
`secrets.*` anywhere under `.github/`), so the browser job reports the proof as `NOT RUN` in its
step summary and as a run annotation — never as a silent absence, and never as a green check.
Moving it into CI means a CD/staging lane opening the QA identity from Pulumi ESC under an
environment-bound OIDC identity.

**No spec in the always-run suite may skip itself (#1690).** A skipped spec is indistinguishable
from a passing one in a summary, so the rule has two halves: `reporters/no-skipped-tests.ts` fails
the run and names every skipped case (Playwright's own exit code counts a skip as success), and
`test/repo-config/e2e-no-skip.test.rb` refuses one at review time. A lane that cannot run must fail
and name what it needs, or be reported as not-run — never pass quietly. The opt-in `visual` project
and the MCP `seed` scaffold are the only exemptions, both by name and for a stated reason.
The runtime half is the one that actually reddens a lane, so it is specified rather than described:
`reporters/no-skipped-tests.test.ts` drives it to its own `onEnd` and asserts the verdict, because
the contract above could only assert the reporter's *text* — `new Set(["visual", "seed"])` and the
config's mention of it — and both stay green on a reporter that has stopped failing anything.
Measured: with the guard logging instead of throwing, that contract passes while the unit spec
fails, and with the exemption inverted seven of its cases fail.

## Conventions

- Start `make dev-local` first, then run setup/tests. The setup script does not launch the app.
- `E2E_WEB_BASE_URL` targets `apps/web` (default `:3000`; the emitted-Worker lane sets it to its own
  derived port, `:8799` in the main checkout and in CI).
- `E2E_EMITTED_WORKER_PORT` pins that derived port — set it when a specific port is wanted, or when
  a checkout's own port is held by something that cannot be freed. Left unset, the derivation above
  runs.
- **Reaching staging (D3 #1369).** When the target is staging rather than a local or
  emitted Worker, the suite presents a Cloudflare Access **service token**:
  `CF_ACCESS_CLIENT_ID` + `CF_ACCESS_CLIENT_SECRET`, turned into the
  `CF-Access-Client-Id` / `CF-Access-Client-Secret` request headers on
  `use.extraHTTPHeaders` by `playwright.config.ts`. It is headers and not a storage
  state because Access reads the credential off each request — which is why #1369 also
  deleted `global-setup.ts`, whose whole job was launching a browser before the run to
  seed the retired WAF gate's `animichi_staging` cookie. Both variables or neither — half a token is answered with the Access login page, and
  `@animichi/contract/access-service-token` refuses it by name before any spec starts.
  It is scoped to the TARGET, and the scoping is a **refusal**, not a filter, because
  `use.extraHTTPHeaders` is context-wide — it rides `context.request` calls too, and
  `web-neon-login.spec.ts` posts a live sign-in to the Neon Auth origin through exactly
  that API. So the config refuses to start when a token is declared and either (a) the
  target is this machine (`isLoopbackHostname` in the contract package owns that list:
  `localhost`, `*.localhost`, all of `127.0.0.0/8`, `[::1]`, `0.0.0.0`, `::`), or (b) any
  other configured origin the suite can reach — `NEON_AUTH_BASE_URL`,
  `VITE_NEON_AUTH_BASE_URL` — sits on a different host from the target. Playwright has no
  per-origin header option; a `context.route` interceptor was the alternative and was
  rejected because it has to be right on every request forever and fails OPEN when it is
  not, whereas a config that will not start cannot leak. The names are declared once, in
  `helpers/neon-auth-origin.ts` (`NEON_AUTH_ORIGIN_ENV_VARS`), and the config's refusal list **is**
  that declaration rather than a copy of it: add a new origin variable there when you add it to a
  spec, and the resolution and the refusal both follow it.
  Get the values with `esc env open lifeodyssey/animichi/staging
  environmentVariables.CF_ACCESS_CLIENT_ID --format string` (and the secret likewise);
  CI takes them from the same ESC environment. `test/repo-config/playwright.test.rb`
  fails if the config stops presenting them.
  **The headers also ride Cloudflare-operated subresources.** `extraHTTPHeaders` is
  context-wide, so a page that loads `challenges.cloudflare.com` (Turnstile) or
  `static.cloudflareinsights.com` sends them the pair too. That is acceptable today — the
  recipient is Cloudflare, the same party that issued the token and terminates Access —
  and the refusal above only covers origins the suite is *configured* to reach, not ones a
  page pulls in. Re-check this the first time a spec loads a subresource from anybody
  else: a non-Cloudflare third party would be a real leak and needs the `context.route`
  interceptor this file argues against, or a narrower target.
- Keep browser assertions user-visible and locale-aware; failure screenshots are automatic.

## Key files + entrypoints

- `playwright.config.ts` — Chromium project, origins, timeouts, trace/screenshot policy.
- `helpers/neon-auth-origin.ts` — the one resolution rule for the Neon Auth origin, shared by the
  config and `web-neon-login.spec.ts`: the first declared name after trimming, so an empty primary
  falls through to the `VITE_` name (`??` would take the empty string and disagree with the app).
- `lane-port.ts` — which checkout gets which port, and why two checkouts cannot get the same one.
- `lane-port-check.ts` — the up-front claim: a stranded listener on the derived port stops the lane
  before a spec runs, naming the port and the process holding it.
- `web-404.spec.ts` — `apps/web` branded-not-found contract.
- `web-chat-*.spec.ts` — `apps/web` chat anonymous / error-state / selection / login-wall flows.
- `web-route-sign-in.spec.ts` — `/routes/$routeId` opened by URL, a document load: a visitor with a
  signed-in session sees the route and one without is asked to sign in to see it, with the login
  one press away. The route loads in the browser only (`ssr: false`); a server-side loader cannot
  see the visitor's session, so a regression to it fails both cases. The sign-in page's layout is
  measured here at 1280 and 1920 wide (centred, rows packed in the middle) and its axe scan.
- `web-route-itinerary.spec.ts` — the plan on `/routes/$routeId`: the stops in walking order with
  their times and pictures, stops with something missing and a fifty-stop route at 1440 and 390 wide,
  the trail on the map and its fallback, and a swipe that starts on the map. The map loads for real
  over `fixtures/blank-basemap.ts`, a hand-built empty PMTiles archive, because the lane has no tiles.
- `web-route-map.spec.ts` — a route's map on the chat's route card and on the saved route's page: the
  stops fill it, their pins apart and clear of its credits button, at 1440 and 390 wide and after a
  phone is turned; an axe scan of both surfaces with the map and without; the credits by keyboard.
- `web-page-language.spec.ts` — the route page, the 404 and the outermost error page each in Japanese,
  Chinese and English, with nothing on them, labels included, left in another language.
- `web-my-routes.spec.ts` — the signed-in home (`/`) as the home of saved routes: each stage's
  label and next step, the always-present 「新しい巡礼」 entry, the failed-read retry, and the
  mobile arrival rule (a caller with a route stays, one without is handed to chat).
- `web-my-routes-deadline.spec.ts` — the saved-route read's deadline (owner 2026-12-03: 「加超时，
  超时也算一种事件」): a read the users service never answers shows the placeholder animation, then
  becomes the retryable failure once the deadline passes, and the retry re-reads the list; on a
  mobile viewport that failure is what releases the splash, so `/` stays rather than handing off.
- `web-my-routes-retry-after-deadline.spec.ts` — the retry on a phone that already reached the
  home list (owner 2026-12-04: once the first answer has shown the list, the decision to stay is
  kept). The re-read refreshes in place under the released splash instead of covering the page
  again, and a re-read that comes back empty lands the empty state on `/` rather than handing the
  visitor to chat — only the first arrival with no route does that.
- `web-neon-login.spec.ts` — **live** Neon Auth login round-trip (AUTH-2 #950): password sign-in
  against the real Neon Auth origin via `context.request`, then the app's `/auth/callback`
  exchange. **Fails by name** without `NEON_AUTH_BASE_URL` + `QA_NEON_USER_EMAIL` +
  `QA_NEON_USER_PASSWORD` (Path A, `docs/ops/auth-migration-neon.md` §4) — it no longer skips
  itself, and `pnpm run test:login` is the recipe that supplies them, from the repo-root
  `.env.test`.
- `live-login-env.test.ts` — the live lane's environment, as a specification (#1813): the real
  `test:login` argv is read from `package.json` and then executed against a throwaway tree, so
  "loads the repo-root `.env.test` when there is one" and "runs unchanged when there is not" are
  measurements rather than greps. It runs no browser and never touches the repository's own
  `.env.test`, which holds credentials.
- `reporters/no-skipped-tests.ts` — the run's verdict on a skipped case: it throws from `onEnd`, so
  the lane exits non-zero and names every skip (Playwright counts one as success). Its two exempt
  projects are `visual` and `seed`; its `ReportedCase`/`ReportedResult` declare the four facts it
  reads, which is what lets the specification drive it with those and nothing else.
- `reporters/no-skipped-tests.test.ts` — that verdict, as a unit specification (#1690): a skip in an
  always-run project refuses the run and is named, both exempt projects stay exempt, and a run with
  no skips reaches no refusal.
- `web-cwv.spec.ts` — CWV observer spec for `apps/web` (CLS gate + LCP warn), sharing thresholds
  from `apps/web/web-cwv.config.ts`.
- `fixtures/map-spike.ts` — canvas pixel reads for the map spike; its ground colours come from
  `apps/web/src/features/map-spike/map-colors.ts`, the same literals `map-style.ts` paints.
- `fixtures/anonymous-visitor.ts` — the `anonymousVisitor` Playwright fixture (`test.extend`) and
  the `test`/`expect` the chat specs import: the signed-out session stub, the entry's Turnstile and
  health stubs, and `enterChat()` (load `/chat`, pass the gate, wait for hydration and the
  composer). It navigates nowhere on its own; a spec calls each step where its own setup needs it,
  so the routes and clocks it registers first keep their place.
- `fixtures/chat-stream.ts` — the recorded agent streams every chat spec replays. The recordings
  carry the envelope the deployed edge sends, `session_id` included (#1903), and
  `RECORDING_SESSION_ID` is the id they assign; `patchSessionId` overrides it for a spec that names
  its own id.
- `../scripts/e2e-setup.sh` — dependency + browser install; no Supabase/Mailpit preparation.
- `../test/repo-config/e2e-spec-coverage.test.rb` — the rule that every committed `*.spec.ts` is in
  the lane or named as outside it.
- `../test/repo-config/e2e_lane_exclusions.rb` — the tables that rule reads: `EXEMPT`,
  `LANE_EXCLUDED_CASES` and `KNOWN_FAILING`, each entry named with the reason it is out.

## Pitfalls

- The pre-cutover magic-link E2E that #537 deleted was Supabase/GoTrue (localStorage token
  injection). It is not coming back: the Neon flow is an HttpOnly cookie on the Neon Auth origin,
  which is exactly why the live login spec signs in through the browser context's shared cookie
  jar rather than injecting a token. Recover the old fixture from git history only for reference.
- The remaining `e2e/fixtures/` hold `anonymous-visitor.ts`, `chat-stream.ts`, its specification
  `chat-stream.test.ts`, and `map-spike.ts`.
