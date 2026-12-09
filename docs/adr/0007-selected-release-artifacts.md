# Select complete immutable releases independently of main push order

Status: accepted for #1564. This amends the delivery-selection and queue decisions in
[ADR 0006](0006-platform-over-handwritten-ci.md). Its preference for native platform capabilities,
separate OIDC audiences, CI-only deployment, and Secrets Store runtime bindings remains unchanged.
Activation requires the platform evidence listed in the [deployment runbook](../ops/deployment.md).

The production path is amended by [ADR 0010](0010-production-topology-without-promotion.md): an
owner-dispatched workflow applies the prod topology program alone, from an existing artifact ID and
that snapshot's staging receipt. The full promotion stays the only path that deploys production
Workers, migrates and publishes. [ADR 0011](0011-egress-deployment.md) deploys the Fly egress service,
which no snapshot carries.

## Decision

A push to main builds a complete release snapshot and publishes its immutable GitHub artifact ID;
the builder then selects that snapshot for staging. A manual dispatch still selects any other
artifact. The trusted main-only `cd.yml` controller accepts an explicit existing `artifact_id`,
deploys it to staging, records what staging tested, and promotes the same artifact after its
production environment approval. There is one deployment controller and no tag path.

For main history A → B → C, selecting B includes A's catalog, schema and foundation prerequisites.
A may be skipped and C may remain undeployed. The release source SHA must belong to the controller's
accepted main history, but it need not equal the controller SHA or the latest remote head.

GitHub owns artifact storage, immutable IDs, cross-run download and digest verification. The
controller uses the official REST API and pinned upload/download actions. Repository policy adds
admission checks for the source repository, successful main-push producer attempt, exact builder
workflow, full-snapshot format, expiry, ID and digest. Missing artifacts are never rebuilt or
substituted during deployment.

Each snapshot carries web server/assets, catalog/users/edge/migrator bundles and deploy configs,
real pushed agent/migrator registry digests, the complete Atlas chain including any baseline
marker, the unchanged Prisma contract and complete native graph, and tracked Pulumi sources plus
their generated pinned Neon SDK. Native Wrangler parses
and seals deploy configuration; consumers compare it with the selected accepted source. The trusted
controller and its scripts always come from the dispatch commit, never from the artifact.

Each environment has one job-level lock covering preflight, foundation, migration, all Workers,
smoke and receipt. `cd-staging` and `cd-production` are independent. The actual production job owns
`environment: production`, so approval protects credential acquisition and execution without
holding the staging lock. `cancel-in-progress: false` preserves active deployments; GitHub's native
single-pending behavior may replace a pending selection. Commit-order queues and `queue: max` retire.

Before any Pulumi apply or Worker upload, the controller verifies remote registry existence,
digest and linux/amd64 image configuration with native Docker inspection, then calls the already
installed migrator's authenticated read-only ledger preflight. Production additionally refuses a
staging-only baseline before all mutations. Missing/empty/partial/divergent/newer ledger state is
not evidence of compatibility. The apply endpoint carries the same bounded metadata into the existing
fixed Durable Object lock. It checks the bundle prefix, repeats the native ledger read and shared
compatibility comparison before ledger creation or DDL, then applies through the selected head.
A prior read is not a reservation of database state.

After the initial Atlas-only preflight, publish the selected migration executor before Prisma
preview: the previous executor cannot see a future artifact's native graph. Wait for both its Atlas
and Prisma bundle identities, then use the public native read-only plan API. Application foundation,
DDL and service publication remain after that preview, inside the same environment lock. Apply
revalidates both owners under the fixed lock and uses Prisma's public control client; it never
translates its graph into another runner. Atlas keeps its existing objects and immutable history,
while Prisma owns only the new agent contract. Receipts bind the native installed marker to the
selected contract, not the configured graph head or the latest source checkout.

The immutable staging receipt binds artifact ID/digest, release and controller SHAs, actual
script-scoped Worker deployment/version IDs, container application/namespace/image identities,
applied schema and successful smoke. It proves that B was tested. Later C staging need not prevent
B's promotion, provided fresh production checks accept B. Worker version IDs differ across scripts
and environments; the promoted identity is the original release artifact and image digests.

## Prerequisites and limits

- #1575 must install the read-only preflight endpoint through the existing authorized CD path before
  #1564 activates. A missing endpoint fails closed; the guarded controller cannot first deploy it
  and then claim that preflight preceded all mutations.
- The new `release-build` environment and `release-build.yml@refs/heads/main` identity need explicit
  native GitHub/Pulumi issuer configuration and a registry credential. Do not borrow the staging
  deployment subject or widen a workflow/ref wildcard. Deploy jobs keep the exact `cd.yml` identity.
- #1565 owns provider-enforced build/foundation/application/smoke authority separation. An ESC export
  filter does not prevent its Pulumi token from opening sibling environments and is not a security
  boundary. The candidate's existing personal Pulumi token model does not prove that separation.
- Production baseline cutover, hostname/routing readiness and runtime-secret provisioning are
  explicit platform prerequisites. A local build, YAML audit or Wrangler dry run proves none of them.
- Platform probes must establish real cross-run artifact verification, registry access, concurrent
  staging/production behavior and approval enforcement before the story is considered complete.

## Amendment 2026-09-15: a main push selects its own snapshot for staging

Owner decision 2026-09-15: every push to main deploys to staging automatically again; production
keeps its approval.

`release-build.yml` gains a second job after `snapshot`, for `refs/heads/main` of
`lifeodyssey/animichi` only. It holds `actions: write` and nothing else, and it dispatches `cd.yml`
on `main` with that run's own artifact ID through the official `gh workflow run`. The builder still
does not deploy; it starts the controller for the snapshot it just published, and it never re-derives
the ID. GitHub states that a `workflow_dispatch` event performed with the repository's `GITHUB_TOKEN`
still creates a workflow run ([triggering a workflow](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)),
and the write-only Actions permission is the dispatch endpoint's own requirement
([create a workflow dispatch event](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)).

Nothing else in the decision above changes. `cd.yml` keeps `workflow_dispatch` with `artifact_id` as
its only trigger, so manual dispatch still selects an older artifact, a re-deploy or a rollback. The
independent `cd-staging` / `cd-production` locks already removed the push-ordering problem that made
staging manual: a superseding push replaces a pending staging selection, while an in-flight staging
or production chain finishes under its own lock.

## Amendment 2026-12-09: production applies database access before it publishes the migrator

The decision above keeps every foundation apply behind the migration preview. In production that
cannot start: the migrator binds secrets the database-access apply creates, wrangler refuses to
publish a Worker bound to a secret that does not exist, and the preview asks the published migrator.
So the production job applies database access first, then publishes the migrator and previews. The
topology apply, DDL and service publication stay behind the preview, and staging keeps the original
order: its secrets exist, and its preview is the one that refuses in practice.

The cost is a release that both rotates a service role's password and has its preview refused: the
stored credential is then the new one while the database still holds the old, until a `/migrate`
succeeds. Between the two applies and the chain that window already existed; a refusal now leaves it
open.
