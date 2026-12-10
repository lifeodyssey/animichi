# Operations Docs

Operational runbooks and environment-facing procedures live here.

Use this directory for:
- deployment and rollback procedures
- Cloudflare hardening and edge-routing notes
- observability and incident-response runbooks
- other long-lived operational docs that are not iteration-specific

Current canonical docs:
- `deployment.md` — Cloudflare Workers deployment runbook (topology, auth flow, env boundaries, rollback)
- `migrations.md` — the Prisma 8 chain as Neon's migration authority, the builder-plan query boundary, CI, and deployment order
- `neon-backup-rpo.md` — Neon PITR placement, RPO/RTO targets, HITL monitor checklist, failed-migrate + bad-migration recovery (N5 / #860)
- `cloudflare-hardening.md` — WAF rate limiting, prompt-injection filtering, rollback for edge rules, BYOK egress red lines (#1248)
- `observability-export.md` — Workers Observability OTLP export to Logfire: the staging and production destinations, shutdown, `LOGFIRE_TOKEN` rotation, export security notes, and the staging leak canary
- `secrets.md` — repository/environment secret inventory, consumers, rotation impact
- `integration.md` — single source for env/secrets layout, domain topology, data path, deploy chain, local dev
- `auth-migration-neon.md` — Neon Auth (Better Auth) cutover runbook (the JWKS-only code cutover is complete: the edge verifies Neon JWKS only, AUTH-2 #950; production acceptance — verifying the seven production Neon Auth identities and email/login behavior — remains owner-pending; see the runbook checklist §5)
- `neon-test-infra.md` — Neon test-base / local proxy operator notes (the 2026-07-17 Neon Local spike findings are archived in `docs/archive/ops/`)
- `git-daily-squash-runbook.md` — W8 git history daily-squash execution runbook (mirror/bundle backup, branch swap or force-with-lease, `main-legacy` retention ≥30 days, rollback, owner checklist; #851/#858)
- `indexnow.md` · `privacy.md` — SEO push and privacy ops notes

Keep iteration task trackers, progress logs, and findings under `docs/iterations/`.

## Repo scripts

- `scripts/git-squash-daily.py` — dry-run daily squash of a ref by Asia/Shanghai
  day. Builds a local-only `dry-run/daily-squash-<ts>` branch where each day's
  tip tree becomes one parent-chained synthetic commit, verifies the final tree
  is identical (`git diff` empty), and prints day/new-commit counts plus the 5
  densest days. **Never pushes** — no push code path exists. Local-only preview
  tool for planning history rewrites; run e.g.
  `python3 scripts/git-squash-daily.py --ref origin/main`. See module docstring
  and `--help` for details.
