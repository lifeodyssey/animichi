#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/6c3fe696c2909582f730a9487d35ef60ccd5472749c2b926135376a335f3d20e/contract';
import startContract from '../../snapshots/6c3fe696c2909582f730a9487d35ef60ccd5472749c2b926135376a335f3d20e/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/94a88debbd3193ff81fa3c85d29640fc723dc808b89aa7dce524a2b4695603cf/contract';
import endContract from '../../snapshots/94a88debbd3193ff81fa3c85d29640fc723dc808b89aa7dce524a2b4695603cf/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';
import { PERF_QUERY_INDEXES } from './perf-query-indexes.ts';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    // Create-before-drop: the replacement composite index must exist before
    // the redundant narrow index goes away, or saved_routes spends the rest of
    // the migration with no user_id index at all.
    return [
      PERF_QUERY_INDEXES,
      this.createIndex({
        schema: 'public',
        table: 'agent_admissions',
        index: 'agent_admissions_session_pending_a2805a6f',
        columns: ['session_id', 'kind', 'id'],
      }),
      this.dropIndex({ schema: 'public', table: 'saved_routes', index: 'idx_saved_routes_user' }),
    ];
  }
}

await MigrationCLI.run(import.meta.url, M);
