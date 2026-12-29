# Deploy the egress service from its own approved workflow

Status: accepted — the owner asked on 2026-12-07 why this service is deployed by hand and not through code; the design recorded here was accepted with its pull request.
That pull request proposes ending the manual-deploy exemption of 2026-09-18, which the owner approves by
merging it. This adds a third production path beside [ADR 0007](0007-selected-release-artifacts.md)'s
full promotion and [ADR 0010](0010-production-topology-without-promotion.md)'s topology run.

## Context

`apps/anitabi-egress` is one Fly app that staging and production share. The upstream allowlisted its
egress IPv4 address, so there is no second copy to try a release on first. It is not a Worker: the
release snapshot does not carry it, and no CD job can deploy it.

## Decision

`.github/workflows/egress-deploy.yml` deploys it.

- **Trigger.** A push to `main` that changes the service's source, its Dockerfile or its Fly
  configuration. The owner can also dispatch it, which deploys `main` as it is.
- **Approval.** Every run waits at the `production` environment, because production uses this service.
- **A workflow of its own.** In `cd.yml` it would wait behind a promotion that has never succeeded, and
  GitHub approves an environment for a whole run, so one click would start the full promotion too.
- **Before the deploy** it checks that the app holds the allowlisted egress address, has a public
  address, runs at most one machine, and that the daily catalog run is not due (05:50–06:30 UTC). A
  manual dispatch can set `allow_during_daily_window` to waive only that window check, never the
  address or machine checks. **After it**, that the service answers, the address is unchanged and one
  machine runs.
- **Going back.** When the service does not answer, the run returns it to the image it ran before. The
  run stays failed and opens the alert.
- **Credential.** Fly offers no exchange for a GitHub identity, so the run uses a Fly deploy token
  limited to this app, held in the Pulumi ESC environment `lifeodyssey/animichi/egress` with the
  expected address. No npm package is installed in the job, so none runs beside the token.

## Why not Pulumi

The owner asked why Fly is not managed by Pulumi. No provider fits:

- Fly's own Terraform provider is archived, and its README says it is
  [not a recommended method of deployment](https://github.com/fly-apps/terraform-provider-fly).
- [`dirien/pulumi-fly`](https://github.com/dirien/pulumi-fly) has had no release since November 2024.
- [`pulumi-fly-machines`](https://github.com/cloudy-sky-software/pulumi-fly-machines) is maintained, at
  version 0.0.22. It cannot read an existing egress address, so it could only allocate a new one, which
  loses the allowlist entry. It has no Redis resource, and Fly's Redis is created
  [only with its CLI](https://fly.io/docs/upstash/redis/).

So the egress address and the Redis stay as they are, outside Pulumi and without its deletion
protection. The workflow checks the address and manages neither.

## Consequences and limits

- **A dependency update alone does not deploy.** The image also copies the workspace's manifest and
  lockfile, but the service has no runtime dependency, so a change there waits for the next deploy
  instead of asking for an approval each time.
- **Going back restores the image, not `fly.toml`.** A release broken by its configuration is repaired
  by reverting the merge. A first deploy has no image to return to.
- **Nothing is proven about the upstream.** The checks never reach it. Whether both sides hold the same
  signing key, and whether the Redis answers, shows at the catalog's next real fetch.
- **IPv4 is preferred, not guaranteed.** When the upstream's name resolves to IPv6 addresses only, the
  request leaves from the app's IPv6 address. This is known and accepted: if the upstream refuses it, the
  catalog stops fetching that work for a day.
- **The Fly token can manage the whole app.** Fly documents it as covering the app and its resources and
  names no exception for addresses, so a leaked one is treated as able to release the egress address.
- **The log is public.** The expected address is a secret in ESC, which the runner masks, and no check
  prints an address.
