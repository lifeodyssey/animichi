# @animichi/contract

Single source of truth for the types exchanged between the **Agent** (client) and the **TS Catalog service** (server).

## What lives here

| File | Contents |
|---|---|
| `src/models.ts` | Zod schemas + inferred TS types: `Point`, `TimedStop`, `TransitLeg`, `TimedItinerary`, `Itinerary`, `Pacing`, `Origin` |
| `src/identity-contract.ts` | Identity matrix (AUTH-1 #945): the `IdentityPolicy` zod schemas (public/anonymous/authenticated rate/quota/budget cells) |
| `src/identity-policy.ts` | `DEFAULT_IDENTITY_POLICY`, the deployed matrix the edge worker reads at runtime — import-free so zod stays out of its bundle (#1285) |
| `src/agent-paths.ts` | `AGENT_PATHS`, the complete Agent HTTP path inventory the edge's routing/rate tables read at runtime — import-free for the same reason (#1285) |
| `src/contract.ts` | oRPC contract + additional response types: `SearchResult`, `NearbyResult` and the `catalogContract` object |
| `src/errors.ts` | Typed error registry: `CATALOG_ERROR_DEFS` (code → status/category/message/data schema), `ErrorCategory`, per-code data schemas, `pickCatalogErrors()` |
| `src/index.ts` | Re-exports everything above |

## Mirror architecture

```
packages/contract/src/models.ts                    ← Zod schemas (source of truth)
         ↓  inferred types
workers/catalog/src/types.ts                       ← Worker-bundle mirror (pure TS interfaces, NO zod)
         ↓  import type only
workers/catalog/src/router.ts, src/adapters/inbound/http/*.ts ← Handlers use local types
```

### Parity guard

`workers/catalog/test/contract-parity.worker.test.ts` asserts **mutual assignability** between every
contract inferred type and the catalog hand-mirror type at compile time (`tsc --noEmit`).
If either side drifts, `tsc` will fail before any tests run.

## Rules

### 1. `import type` only in the catalog's type mirror (never a value import)

`workers/catalog/src/types.ts` is a **type-only module** — pure `interface`/`type` declarations,
no `import` of runtime values, no zod. The catalog's one value import of a zod-bearing contract
module is its oRPC boundary: `workers/catalog/src/router.ts` imports `catalogContract` from
`@animichi/contract` to implement it, the handler/contract boundary `workers/catalog/AGENTS.md`
sanctions for zod. Its other value imports (`@animichi/contract/constants`,
`@animichi/contract/public-catalog`, `@animichi/contract/anitabi-display`) are import-free modules
that carry no zod. The parity test uses `import type` exclusively.

```ts
// CORRECT — in the type mirror, handlers and tests
import type { Point } from "@animichi/contract/models";

// WRONG — pulls the zod runtime into the Worker bundle from outside the oRPC boundary
import { Point } from "@animichi/contract/models";
```

### 2. Import through the workspace package

The catalog depends on `@animichi/contract` (`workspace:*`) and imports its published entries
(`@animichi/contract`, `@animichi/contract/public-catalog`, …). The parity test is the exception:
it reaches the sources by relative path (`../../../packages/contract/src/*`).

## OpenAPI compatibility gate (`/v1`)

`scripts/vet-openapi.ts` (`pnpm run vet:openapi <baseline.json> <candidate.json>
--document <name>`, issue #1005 AC4/AC5) classifies a published-baseline → candidate
OpenAPI change across endpoints, schemas (including request/response schema
presence), requiredness (properties and the request-body `required` flag), enum
members, and error responses. Breaking changes exit 1, additive changes exit 0,
and a future major path (`/v2/…`) is rejected unless its superseded `/v1`
operation carries `deprecated: true` + `x-sunset`.

The package's own `test` script runs the gate (`vet:baseline` →
`scripts/vet-openapi-baseline.ts`, #1358) for every published document (`openapi.json`,
`users-openapi.json`, `agent-openapi.json`), locally and in CI's affected matrix alike:

- **Baseline** = the same document at the merge-base with the PR's base branch
  (the published contract). A brand-new document has no baseline and is
  all-additive; a merge base the repository cannot read (missing tree or blob,
  shallow clone) exits 1 rather than approving an unreviewed deletion. The
  #1005 AC3 bootstrap fallback was deleted in #1347.
- **Candidate** = the regenerated document (byte-stable emission; drift fails
  first).
- **Approval** = the committed record under `approved-breaking-changes/`, one file
  per entry (#1673), and the only approval the gate reads. An entry names one
  intentional breaking change exactly — document, method, path, kind — with the
  issue that argued it and the date it was approved, and it applies only to the
  document the run names. A near
  miss approves nothing, and no entry can approve a category. Adding an approval
  is adding a file named `<issue>-<method>-<path-slug>-<kind>.json`:
  `scripts/openapi/approved-breaking-changes.ts` reads the directory, so two cards approving
  a change at the same time never touch the same file. An entry is valid
  while its removal is realised in the document being vetted — an
  `endpoint-removed` path answers no method, a `method-removed` method+path is
  absent — so a landed approval stays valid once its change has left the diff
  and needs no cleanup commit, while an entry whose operation
  is still advertised fails the run: an approval cannot precede the removal it
  names.
  Only operation removals are recordable, because they are the breaking kinds
  whose realised state the document itself can confirm
  (`test/approved-breaking-changes.test.ts` holds the entry hygiene).
- The **normal gate never passes `--allow-breaking`**. Unapproved breaking `/v1`
  changes fail closed; additive changes pass. That flag is the manual human
  override — it waives every breaking change in one run, never reads the record,
  and is never wired into the normal PR path silently.

The wiring is pinned by `test/vet-gate.test.ts` (the package `test` script's
invariant + CLI behavior), the record by `test/openapi-approvals.test.ts`,
`test/approved-breaking-changes.test.ts` and `test/vet-record-cli.test.ts`, and
the classifier by `test/openapi-diff-endpoints.test.ts`,
`test/openapi-diff-schemas.test.ts`, `test/openapi-diff-errors.test.ts`,
and `test/openapi-gate.test.ts`, so the enforcement cannot silently
disappear.

## Error contract

Errors cross the catalog → agent boundary as oRPC error envelopes. A thrown
`ORPCError` serializes (via `OpenAPIHandler`) to HTTP status = `error.status`
with the JSON body:

```json
{ "defined": true, "code": "ROUTE_TOO_MANY_CLUSTERS", "status": 422,
  "message": "Route exceeds the maximum number of areas",
  "data": { "cluster_count": 62, "max_clusters": 50 } }
```

`src/errors.ts` is the registry — one entry per code:

| Field | Meaning |
|---|---|
| `code` | String-literal error code, the cross-service identity of the failure |
| `status` | HTTP status the envelope travels on |
| `category` | `user_actionable` \| `retryable` \| `system` — drives client behavior |
| `message` | Static default message (safe, English, for logs/debugging — never shown to users) |
| `data` | Zod schema for the structured parameters carried by the error |

### Categories drive behavior

| Category | Client behavior |
|---|---|
| `user_actionable` | Do NOT retry. Map the code + `data` to localized guidance the user can act on (e.g. "narrow your selection to at most 50 areas"). |
| `retryable` | Transient infra/upstream failure. Retry with backoff; if exhausted, tell the user to try again shortly. |
| `system` | Our-side fault. Do NOT retry. Show a generic apology; alert via logs. |

`category` is intentionally **not on the wire**. Each client derives it from
`code` via its own mirror table, so a compromised or buggy server cannot flip a
client into unexpected behavior.

### Trust boundary (SD-19)

The envelope `message` is **untrusted upstream content**. Clients may log it,
but must never show it to users, embed it in LLM prompts, or store it on
exception `str()`. All user-visible text comes from the client's own mapping
table, built from `code` + validated `data`.

### Two mirrors, one registry

```
packages/contract/src/errors.ts        ← registry (zod, source of truth)
workers/catalog/src/adapters/inbound/http/errors.ts ← Worker mirror (no zod) + ORPCError constructors
```

Parity between the contract and the Worker mirror is enforced at compile time
by `workers/catalog/test/contract-parity.worker.test.ts`.

### Adding a new error code (checklist for stories)

1. **Contract** — in `src/errors.ts`: add the zod `data` schema and the
   `CATALOG_ERROR_DEFS` entry (`status`, `category`, `message`, `data`). Attach
   it to the owning procedure in `src/contract.ts` via
   `.errors(pickCatalogErrors([...]))`. Run `pnpm emit:openapi` and commit the
   regenerated `openapi.json`.
2. **Catalog worker** — mirror the entry in `workers/catalog/src/adapters/inbound/http/errors.ts`
   (interface + `CATALOG_ERRORS` entry + a typed constructor that sets
   `defined: true`). Throw it at the site. Extend the parity assertions in
   `workers/catalog/test/contract-parity.worker.test.ts` and add a wire-shape
   test in `workers/catalog/test/errors-wire.worker.test.ts`.
3. **Pick the category deliberately**: can the user change something to make
   the call succeed? → `user_actionable`. Would an identical retry plausibly
   succeed? → `retryable`. Otherwise → `system`.

Never throw a bare `ORPCError("BAD_REQUEST", ...)` / plain `Error` for a
failure the agent or the user is expected to react to — register a code.
