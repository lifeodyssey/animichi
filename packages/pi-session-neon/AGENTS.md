# pi-session-neon — AGENTS.md

Native Pi Storage/SessionRepo. Root guide: `../../AGENTS.md`.
The Postgres schema it runs on — the Prisma 8 contract, its single migration chain and the
session/admin/catalog/users tables — lives in `@animichi/db-schema`; see
[`packages/db-schema/AGENTS.md`](../db-schema/AGENTS.md). This package has no schema or migration
owner role and depends on that package only through its contract/types exports.

- `pnpm run lint` — type-aware oxlint, warnings denied.
- `pnpm run typecheck` — TypeScript 7.
- `pnpm run test` — the `*.unit.test.ts` files plus `test/contract-types.test.ts`, with no
  container and no coverage gate. It is where those unit files run; `test:integration` stopped
  globbing them in #1771, and the retired `test:unit` named exactly this list.
- `pnpm run test:integration` — Node's test runner, one reused test-postgres container and a
  disposable database of its own. `--test-isolation=none` shares the imported setup and serial
  tests; each test resets that database. Never point these tests at a live Neon database.
  `test/postgres.ts` creates the shared database from pristine `template0` and migrates it with
  the `@animichi/db-schema` chain, which builds every object the suites touch. Both are created on
  the cluster `startTestPostgresCluster` opens, which applies no chain of its own (#1783) — one
  chain per database. Node's native coverage enforces 95% lines on `src/` and writes
  `coverage/lcov.info` for CI.

The contract stores published Pi `Entry`, `UsageRow` and `SessionMetadata` directly.
Do not create a custom Session, transcript converter, TurnStore or operation state machine.
The public entry exports `NeonStorage` and `NeonSessionRepo`, accepting native
`PostgresClient<Contract>`; the caller owns its lifecycle. All ten public conformance factories
run as `agent_svc`. Repositories return upstream `StorageBackedSession`; native commit validation
and fork snapshots remain authoritative. Admitted commits/snapshots queue per handle, while
PostgreSQL transactions and a session row lock own durable sequencing.
The business SQL examples under `test/` prove schema constraints and PostgreSQL transactions;
production admission, recovery and settlement must test their actual writers in their own cards.

`@animichi/test-postgres`, `pg` and Node APIs are test-only. Production callers provide
Prisma's supported Worker connection lifecycle. The browser bundle test rejects Node-only
conformance/test imports. Deployed APAC latency and real-tool measurements remain pending.

Schema authoring rules, raw-SQL postchecks and the migration chain live in
`packages/db-schema/AGENTS.md`; change the schema there, then consume the regenerated contract
here.
