#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/3e35161c50b1d6cd9da64a1a0a25099d0e749341fd40e1f21bce3c433df2b885/contract';
import endContract from '../../snapshots/3e35161c50b1d6cd9da64a1a0a25099d0e749341fd40e1f21bce3c433df2b885/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/6c3fe696c2909582f730a9487d35ef60ccd5472749c2b926135376a335f3d20e/contract';
import startContract from '../../snapshots/6c3fe696c2909582f730a9487d35ef60ccd5472749c2b926135376a335f3d20e/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, sql } from '@prisma/orm-postgres/migration';
import { PERF_QUERY_INDEXES } from './perf-query-indexes.ts';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createIndex({
        schema: 'public',
        table: 'agent_admissions',
        index: 'agent_admissions_session_pending_e3e4c605',
        columns: ['session_id', 'kind', 'id'],
        extras: { where: sql`state IN ('pending', 'accepted')` },
      }),
      PERF_QUERY_INDEXES,
    ];
  }
}

await MigrationCLI.run(import.meta.url, M);
