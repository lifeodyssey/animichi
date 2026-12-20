# db-schema — AGENTS.md

Pure Postgres data-plane schema for Animichi: the Prisma 8 contract and its one migration chain.
Root guide: `../../AGENTS.md`. This package has no agent-runtime dependency; `@animichi/db-schema`
is consumed through `@animichi/db-schema/contract`, `@animichi/db-schema/types` and
`@animichi/db-schema/migrations`. Catalog, users, the API Worker and the migrator load those
exports directly; `@animichi/pi-session-neon` owns native Pi Storage/SessionRepo on the contract's
session tables.

## What the contract owns

Prisma 8 owns every object this package's chain builds through `src/contract.prisma` and native
`migrations/`: the seven native agent tables (four Pi session tables plus three admission,
recovery and settlement tables) and the 17 catalog/users data-plane tables adopted from the
retired chain this one replaced, and — as raw SQL rather than contract tables — the conversation
ledger and the three usage meters `workers/api/src` writes (`conversation-ledger.ts`,
`usage-meters.ts`, `user-daily-message-count.ts`). One authority owns the whole data plane (#1636).
No object has two migration owners; do not re-declare an object the chain already builds.

- `pnpm run lint` — type-aware oxlint, warnings denied.
- `pnpm run typecheck` — TypeScript 7.
- `pnpm run test` — the `*.unit.test.ts` files, with no container and no coverage gate.
- `pnpm run test:integration` — Node's test runner, one reused test-postgres container and a
  disposable database of its own. `--test-isolation=none` shares the imported setup and serial
  tests; each test resets that database. Never point these tests at a live Neon database.
  `test/postgres.ts` creates the shared database from pristine `template0` and migrates it with
  this chain; the migration-target ACs create their own `template0` database the same way. Both
  are created on the cluster `startTestPostgresCluster` opens, which applies no chain of its own
  (#1783) — one chain per database.

The owner approved three exceptions for Prisma's generated output, and only that output:
`consistent-type-definitions` and `no-empty-object-type` on 2026-09-10, plus `array-type` on
2026-09-14 because each emitted contract declares four `ReadonlyArray<T>` properties that the
generator cannot emit as `readonly T[]`. Package `.oxlintrc.json` limits all three exceptions
to exactly `src/contract.d.ts` and `migrations/snapshots/*/contract.d.ts`; handwritten code,
editable migrations and every other generated path keep the full rule set, and TypeScript keeps
`skipLibCheck: false`. Never regenerate the contracts to silence a rule.

Separately, for #1626 the owner approved on 2026-09-14 one exception to root `AGENTS.md`'s
300-line file cap: `packages/db-schema/src/contract.prisma` may exceed it, because Prisma 8's
loader reads exactly one contract source file (a directory path fails `CONTRACT.SOURCE_LOAD_FAILED`
/ `EISDIR`) and its 315 non-comment lines cannot be formatted under the cap. No other path is
exempt: every other handwritten file in the package remains subject to that cap.

Author contract changes in Prisma's PSL, run `contract:emit`, then use native `migration plan`
with an explicit origin when no development ref exists. Regenerate edited native migrations
through `pnpm run migration:emit -- migrations/app/<dir>`, which runs the rendered `migration.ts`;
never hand-edit generated hashes or SQL bundles. Prisma's emitters write JSON without a final
newline, so both entrypoints finish by restoring it (`scripts/generated-artifacts.ts`) — a
regenerated tree is already `end-of-file-fixer`-clean, and running either entrypoint twice
leaves no diff.
`rawSql` is spec §4.1's escape hatch for what the contract planner does not express: grants and
role prechecks, extensions, trigger functions and triggers, generated columns, the
operator-class / descending index DDL schema verification cannot read, and the agent tier's
own ledger and meters — `daily_usage.cost_usd` is `NUMERIC(14,6)` and Prisma 8's PSL carries no
precision or scale. Every object installed that way gets a postcheck that NAMES it, because
`db verify` ignores what the contract does not claim. Install that DDL exactly and prove the
semantics in `pg_catalog` (`data-plane-indexes.ts`), because dropping them to match the
introspectable IR weakens live PostgreSQL. Runtime record validation belongs to native Pi
session APIs.

The chain this one replaced was deleted in #1636, so there is nothing left to consult: this
package's contract and `migrations/app/` are the whole record of what a database contains. The two
unpublished #1539 draft migrations were replaced by that two-node chain. The omissions —
`points.embedding` and `idx_points_embedding`, `locations.location`, and every agent-domain table
with no live reader — are authorized by `docs/specs/2026-09-12-prisma8-database-layer-spec.md`
§4.8.3–§4.8.4 and §4.12, not by #1539. The five `workers/api/src` reads — `sessions`,
`turn_reservations`, `daily_usage`, `anon_daily_message_count`, `user_daily_message_count` — are
built here, carrying every column a live statement names and no other.

The migration-target tests apply the chain from zero on their own `template0` database, prove
replay changes nothing, prove an earlier head leaves the later node pending, and cover B selected
while C exists, backward refusal and conflicting pre-existing table refusal. Release migration
selection must use the chosen artifact's contract hash, not the latest checkout.

One frozen copy of the shape this chain replaced survives as a TEST FIXTURE
(`packages/test-postgres/sql/drizzle-era-catalog.sql`). Two test lanes read it: the agent's
catalog-tool lane (`packages/agent/integration-test/catalog-postgres.ts`) installs it on a database
of its own, because its `catalog-seed.ts` writes the scalar `points` coordinates the Prisma plane
generates; and `workers/catalog/test/geocode-migration-parity.node.test.ts` reads it as text
to pin the table shapes its geocode seed relies on. It is not an authority and nothing applies
it to a shared or live database; it goes when neither lane needs the pre-Prisma shape any more.
