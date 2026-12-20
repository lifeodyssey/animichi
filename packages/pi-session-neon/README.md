# Native Pi session storage

Pi's published `Storage` and `SessionRepo` (at the version the workspace catalog pins) implemented
directly on the native session tables of the `@animichi/db-schema` Prisma 8 contract.
`NeonStorage` and `NeonSessionRepo` accept a native `PostgresClient<Contract>` from that package;
the caller owns its connection lifecycle. The repository returns upstream `StorageBackedSession`.
Runtime admission, recovery and billing remain separate production writers.

The schema follows the [published SDK types](https://github.com/earendil-works/pi/blob/d981de1229ef899957bbe968bc8dcda02a21f477/packages/agent/src/harness/session/types.ts)
and [official SQLite backend](https://github.com/earendil-works/pi/blob/d981de1229ef899957bbe968bc8dcda02a21f477/packages/session-backends/sqlite-node/src/sqlite/migrations/001_initial.sql).

| Table | Authority |
| --- | --- |
| `pi_sessions` | Native `SessionMetadata` and the transaction's next sequence. Parent metadata is provenance; deleting a fork source does not invalidate a fork. |
| `pi_records` | Native `Entry` or `UsageRow` JSON with one shared identity and sequence namespace. |
| `pi_scalar_values` | Native value address, sequence and JSON value; row absence differs from a stored null. |
| `pi_list_values` | Native list address and sequence-indexed elements. |
| `agent_admissions` | The spec's `admission_intents`: stable session/client request key, model operation ID, identity, payer and reservation/refund coordinates. |
| `agent_open_operations` | The spec's `open_operations` auxiliary recovery index. No lease, queue or execution state. |
| `agent_settlements` | The spec's pending-settlement record: independently discoverable operation obligation, ledger cursor and `settled_at` guard. |

The contract, its single migration chain and every table the data plane owns are documented in
[`@animichi/db-schema`](../db-schema/README.md) and its
[`AGENTS.md`](../db-schema/AGENTS.md). Native Pi tables receive only `agent_svc` grants; Pi
entries and usage are append-only for that role, and deleting a session removes its native rows by
cascade.

`Storage.commit` holds the session row lock for the entire SQL transaction,
uses public `prepareStorageCommit` and `validateCommittedWrites`, advances `next_seq` for **every**
Write (including deletions), and returns the SDK result/read shapes. The same native validation
covers fork writers. A shared record table enforces entry/usage identity and sequence
uniqueness; ordinary checks prevent indexed fields diverging from the native JSON payload.
Native Pi validation owns visible parent references. Usage's optional `entryId` is not a foreign
key, matching upstream.

Native lists are supported. The Neon fork copies entries and scalars, **not lists** — unchanged
by pi 0.87.1, whose fork change teaches only the in-memory and JSONL backends to carry list
elements; domain state and frozen-prefix correctness must not depend on list-preserving fork.
No list-copy implementation or conversion layer is introduced here.

Prisma 8 rc.9 reparsed JSON root strings after its PostgreSQL driver had already decoded them, and
a pinned patch to that driver corrected it. From rc.15 the runtime driver returns every column as
the text PostgreSQL printed and the JSON codecs decode it once, so the patch left with the rc.24
upgrade. `test/json-values.db.test.ts` keeps the string regressions it was written for; never
disable them or convert root strings into another storage format.

Run `pnpm --filter @animichi/pi-session-neon test:integration` from the repository root. The
existing workspace discovery selects this package in the local affected gate and CI matrix
automatically.

Each Storage handle queues admitted commits and fork snapshots. Fork reads use one native
repeatable-read transaction; destination publication is a separate atomic transaction. All ten
public conformance factories run against disposable PostgreSQL as `agent_svc`. The browser bundle
check excludes Node-only conformance and database-test infrastructure. Local conformance does not
measure a deployed APAC DO-to-Neon turn; that hosted latency gate remains outstanding.
