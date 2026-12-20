import { rawSql } from '@prisma/orm-postgres/migration';
import { tableOid } from './table-oid.ts';

// The signed-in twin of `anon_daily_message_count`: how many messages one
// verified member has reserved today, so the per-user daily cap meters
// payer "user" the way the anonymous counter meters payer "anon".
// `workers/api/src/agent/{admission/reserve-quota,admission/void-unaccepted,
// settlement/settlement-accounting}.ts` write and read it.
//
// It stays out of the data-plane contract like its anonymous twin: spec §4.12
// keeps the agent domain out of it, and the house rule (`AGENTS.md` — rawSql is
// the escape hatch for the agent tier's own meters) keeps the two counters in
// one shape. This package's contract change is the adjacent
// `agent_admissions` reservation check, which must admit `payer = 'user'`
// before any row can point here. There is no old data to carry: the table is
// new, so the day it ships every member starts at zero.
//
// The grants mirror the anonymous counter's exactly (`access.ts`):
// `agent_svc` holds the four mutable privileges; `jobs_svc` retains delete and
// read, because the counters' retention sweep lives outside this repo.
export const USER_DAILY_MESSAGE_COUNT = rawSql({
  id: 'user-daily-message-count',
  label: 'Create the signed-in daily message counter',
  operationClass: 'additive',
  target: { id: 'postgres' },
  precheck: [{
    description: 'require the agent-tier service roles',
    sql: `SELECT count(*) = 2 AS result
      FROM pg_roles
      WHERE rolname IN ('agent_svc', 'jobs_svc')`,
  }],
  execute: [{
    description: 'create the per-user daily message counter',
    sql: `CREATE TABLE public.user_daily_message_count (
  usage_date date NOT NULL,
  user_id text NOT NULL,
  message_count bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (usage_date, user_id)
)`,
  }, {
    description: 'grant agent service access to the signed-in meter',
    sql: `GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.user_daily_message_count TO agent_svc`,
  }, {
    description: 'grant jobs retention access to the signed-in meter',
    sql: `GRANT DELETE, SELECT ON TABLE public.user_daily_message_count TO jobs_svc`,
  }],
  postcheck: [{
    description: 'verify user_daily_message_count is keyed by day and member',
    sql: `SELECT (
    SELECT array_agg(attribute.attname::text ORDER BY key.key_position)
    FROM pg_constraint AS key_constraint
    CROSS JOIN LATERAL unnest(key_constraint.conkey) WITH ORDINALITY AS key(column_number, key_position)
    JOIN pg_attribute AS attribute
      ON attribute.attrelid = key_constraint.conrelid AND attribute.attnum = key.column_number
    WHERE key_constraint.conrelid = ${tableOid('user_daily_message_count')} AND key_constraint.contype = 'p'
  ) = ARRAY['usage_date', 'user_id']::text[] AS result`,
  }, {
    description: 'verify updated_at defaults to now()',
    sql: `SELECT (
    SELECT pg_get_expr(attrdef.adbin, attrdef.adrelid)
    FROM pg_attrdef AS attrdef
    JOIN pg_attribute AS attribute
      ON attribute.attrelid = attrdef.adrelid AND attribute.attnum = attrdef.adnum
    WHERE attrdef.adrelid = ${tableOid('user_daily_message_count')} AND attribute.attname = 'updated_at'
  ) = 'now()' AS result`,
  }, {
    description: "verify agent_svc's explicit grants are exactly DELETE, INSERT, SELECT, UPDATE",
    sql: `SELECT COALESCE((
    SELECT array_agg(DISTINCT privilege_type::text ORDER BY privilege_type::text)
    FROM information_schema.role_table_grants
    WHERE grantee = 'agent_svc' AND table_schema = 'public' AND table_name = 'user_daily_message_count'
  ), ARRAY[]::text[]) = ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::text[] AS result`,
  }, {
    description: "verify jobs_svc's explicit grants are exactly DELETE, SELECT",
    sql: `SELECT COALESCE((
    SELECT array_agg(DISTINCT privilege_type::text ORDER BY privilege_type::text)
    FROM information_schema.role_table_grants
    WHERE grantee = 'jobs_svc' AND table_schema = 'public' AND table_name = 'user_daily_message_count'
  ), ARRAY[]::text[]) = ARRAY['DELETE', 'SELECT']::text[] AS result`,
  }],
});
