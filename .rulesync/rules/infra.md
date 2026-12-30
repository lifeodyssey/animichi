---
root: false
targets:
  - "*"
globs:
  - "infra/**"
---
# Pulumi IaC rules

- Pulumi (TypeScript, `infra/index.ts`) is the IaC for Cloudflare. Use the `pulumi` skill.
- **Scope**: R2 (catalog media), Worker Custom Domains/routes, DNS, secrets. **No
  Hyperdrive** — the catalog reaches Neon over a per-request `pg` connection from
  `@prisma/orm-postgres/serverless` (#1633), which needs only a connection string that Neon's
  direct host supplies (`docs/specs/2026-09-12-prisma8-database-layer-spec.md` §4.2).
  DNS for the web Custom Domains is intentionally absent
  from Pulumi: Cloudflare creates and owns those records as part of the Custom Domain resource.
  The Pulumi-owned DNS surface is the proxied `www` placeholder used by the redirect rule.
- **Split-brain rule**: *routes belong to Pulumi, worker code belongs to wrangler* — a no-route
  `wrangler deploy` must not clobber Pulumi-managed routes.
- **State backend = Pulumi Cloud**, org `lifeodyssey`, declared by `backend.url` in each
  `Pulumi.yaml`; stack encryption is Pulumi Cloud's managed provider (#1077). CI logs in with
  `pulumi/auth-actions` (GitHub OIDC), which mints a short-lived personal Pulumi access token
  scoped to `user:lifeodyssey` per run — no long-lived Pulumi access token, backend URL, R2 state
  keys, or passphrase are stored in GitHub secrets.
- Stacks: `Pulumi.yaml` + `Pulumi.staging.yaml` + `Pulumi.prod.yaml`.
- **Secrets** live in Pulumi encrypted config (`secure:` in the stack file) / ESC — never plaintext.
  CI uploads no runtime secret (#1364): the `infra/database-access` stack provisions the
  Cloudflare Secrets Store entries the Workers bind (`cloudflare.SecretsStoreSecret`), and
  `docs/ops/secrets.md` records how the edge runtime secrets outside the store are rotated.
- Production `pulumi up` requires explicit user approval; normal deploys use the GitHub
  `production` environment gate.
