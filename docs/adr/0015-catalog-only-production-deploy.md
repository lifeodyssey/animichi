# Deploy the private production catalog for its first fill

Proposed for the first production catalog release. This amends [ADR 0007](0007-selected-release-artifacts.md)
and [ADR 0010](0010-production-topology-without-promotion.md) by allowing one more production
workflow to publish Workers and run migrations.

## Context

The catalog can fill its first 21 works and publish a snapshot before the site opens. Full CD
also publishes users, API and web. Closing the domain would still leave those Workers deployed.
Adding a switch to CD would give two different outcomes the same production approval prompt and
would change the meaning of its five-Worker receipt.

## Decision

Only the owner dispatches `catalog-prod-deploy.yml` on `main`. The owner approves **Catalog
production / deploy** in the `production` environment. Selection and deployment both verify the
complete release and its staging receipt, with both digests fixed across approval. The controller
checks the sealed configuration and the compiled catalog entrypoint before obtaining credentials.
An ordinary daily release contains first-fill comparisons too, so the guard requires the compiler's
single first-fill mode declaration. An unrecognized build format fails closed.

The workflow applies the shared database-access program, deploys the migrator, previews and applies
the Prisma chain, verifies the catalog schema and deploys the private catalog. The production
migrator trusts this workflow's exact main ref in addition to CD. Staging still trusts CD alone.
The topology workflow provisions the buckets separately, with its existing preview and approval.
The catalog run changes no routes and performs no legacy container cleanup.

## Consequences

- The shared database-access program also provisions credentials for services that stay undeployed.
  The migrator keeps its existing OIDC-protected HTTPS endpoint. Catalog has no public endpoint.
- `catalog-prod-deploy` serializes these deployments without queuing behind a waiting full promotion.
  The controller checks for active full promotions at selection and before the database-access
  update. Only the owner can prevent a later overlapping approval. Finish topology first.
- A separate catalog receipt records the live version, tag match and binding names. The batches run
  later. Verify the snapshot and staging backup before restoring the staging import binding.
- The selected catalog mode also applies if the same snapshot is promoted through full CD. Returning
  to ordinary daily ingestion requires a separately reviewed release through full CD.

See the [deployment runbook](../ops/deployment.md#catalog-only-production-deployment) for selection,
recovery and cutover.
