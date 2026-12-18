/**
 * SUT: the API Worker's request gateway for the Users OpenAPI document. Every
 * advertised Users operation must be reachable through the USERS service
 * binding after the edge's contract-derived route matching.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createWorkerApp } from "../src/app.ts";
import { alwaysAllowGuard, stubCtx } from "./doubles/entry-env.ts";
import { USERS_BINDING_PREFIX } from "@animichi/contract/internal-binding";
import {
  advertisedOperations, authed, concretePath, readAdvertisedDocument, type AdvertisedOperation,
} from "./doubles/advertised-operations.ts";

function usersEnv(users: { fetch(req: Request): Promise<Response> }) {
  return { EDGE_GUARD: alwaysAllowGuard, USERS: users } as never;
}

/** A USERS binding that records whether a request reached it. */
function usersBinding(reached: { value: boolean }) {
  return {
    fetch: () => {
      reached.value = true;
      return Promise.resolve(new Response("users"));
    },
  };
}

async function assertUsersOperationReachable(operation: AdvertisedOperation): Promise<void> {
  assert.equal(operation.path.startsWith(USERS_BINDING_PREFIX), true);
  const reached = { value: false };
  const app = createWorkerApp({ authenticate: authed });
  const env = usersEnv(usersBinding(reached));
  const res = await app.request(concretePath(operation.path), { method: operation.method }, env, stubCtx);
  assert.equal(res.status !== 404, true, `${operation.method} ${operation.path} must not 404`);
  assert.equal(reached.value, true, `${operation.method} ${operation.path} must reach the USERS binding`);
}

void test("every Users OpenAPI operation is reachable through the USERS binding", async () => {
  const usersOps = advertisedOperations(readAdvertisedDocument("users-openapi.json"));
  assert.ok(usersOps.length > 0, "users-openapi.json must advertise operations");
  for (const operation of usersOps) {
    await assertUsersOperationReachable(operation);
  }
});
