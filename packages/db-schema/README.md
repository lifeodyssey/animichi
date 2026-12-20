# @animichi/db-schema

Pure Postgres data-plane schema: the Prisma 8 contract and its one migration chain. No agent
runtime dependency.

Exports:

- `@animichi/db-schema/contract` — the emitted contract JSON.
- `@animichi/db-schema/types` — the emitted contract TypeScript types.
- `@animichi/db-schema/migrations` — the committed Prisma migration chain.

Run the package gates from the repository root:

```sh
pnpm --filter @animichi/db-schema lint
pnpm --filter @animichi/db-schema typecheck
pnpm --filter @animichi/db-schema test
pnpm --filter @animichi/db-schema test:integration
```

Schema authoring and migration rules are in [`AGENTS.md`](./AGENTS.md).
