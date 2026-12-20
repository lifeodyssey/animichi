import assert from "node:assert/strict";
import { test } from "node:test";
import postgresServerless from "@prisma/orm-postgres/serverless";
import { geographyRuntimeDescriptor } from "@animichi/prisma-geography/runtime";
import type { Contract } from "@animichi/db-schema/types";
import contract from "@animichi/db-schema/contract" with { type: "json" };
import { scanEntries } from "../src/entries.ts";
import type { SessionDatabase, SessionTransaction } from "../src/database.ts";

function extractSql(plan: unknown): string {
  if (typeof plan !== "object" || plan === null || !("ast" in plan)) throw new TypeError("expected plan with ast");
  const { ast } = plan;
  if (typeof ast === "object" && ast !== null && "parts" in ast && Array.isArray(ast.parts)) {
    return ast.parts.filter((part): part is string => typeof part === "string").join("$");
  }
  throw new TypeError("expected raw-query ast parts");
}

function captureScanDb(): { db: SessionDatabase; runtime: Pick<SessionTransaction, "query">; sqls: string[] } {
  const client = postgresServerless({ contract: contract as unknown as Contract, extensions: [geographyRuntimeDescriptor] });
  const sqls: string[] = [];
  const runtime: Pick<SessionTransaction, "query"> = {
    query: ((plan: unknown) => {
      sqls.push(extractSql(plan));
      return Promise.resolve([]);
    }) as unknown as SessionTransaction["query"],
  };
  return { db: { raw: client.raw } as unknown as SessionDatabase, runtime, sqls };
}

void test("scanEntries emits explicit ORDER BY seq ASC for default and asc ordering without CASE", async () => {
  const { db, runtime, sqls } = captureScanDb();
  await scanEntries(db, "session-1", { fromSeq: 2, toSeq: 10, limit: 5 }, runtime);
  await scanEntries(db, "session-1", { order: "asc" }, runtime);
  assert.equal(sqls.length, 2);
  for (const sql of sqls) {
    assert.match(sql, /ORDER BY seq ASC/);
    assert.doesNotMatch(sql, /ORDER BY CASE/i);
  }
});

void test("scanEntries emits explicit ORDER BY seq DESC for desc ordering without CASE", async () => {
  const { db, runtime, sqls } = captureScanDb();
  await scanEntries(db, "session-1", { order: "desc", type: "message", limit: 20 }, runtime);
  assert.equal(sqls.length, 1);
  assert.match(sqls[0] ?? "", /ORDER BY seq DESC/);
  assert.doesNotMatch(sqls[0] ?? "", /ORDER BY CASE/i);
});
