/**
 * SUT: every 503, 401 and business 400 path through the users Worker entry
 * (`createUsersApp`), asserting each refusal is a contract-defined oRPC
 * envelope that parses against `USERS_ERROR_DEFS`. The framework 404 and oRPC's
 * own BAD_REQUEST/INTERNAL_SERVER_ERROR are deliberately not contract errors.
 */
import {
  IDEMPOTENCY_KEY_HEADER, IDEMPOTENCY_KEY_MAX_LENGTH, USERS_ERROR_DEFS, type UsersErrorCode,
} from "@animichi/contract";
import { describe, expect, it } from "vitest";
import { createUsersApp, type Env } from "../src/index";
import { identityHeaders, TEST_ENV } from "./identity-fixture";
import { fakeUsersPrisma } from "./fake-users-prisma";

const ROUTE_ID = "00000000-0000-4000-8000-00000000000a";
const SAVED_ROUTES = "/v1/users/saved-routes";
const OPERATIONS = [
  { method: "GET", path: SAVED_ROUTES },
  { method: "POST", path: SAVED_ROUTES },
  { method: "DELETE", path: `${SAVED_ROUTES}/${ROUTE_ID}` },
] as const;

const UNAVAILABLE_ENVS: readonly { label: string; env: Env }[] = [
  { label: "DATABASE_URL is absent", env: { ENVIRONMENT: "test" } },
  { label: "DATABASE_URL is empty", env: { ENVIRONMENT: "test", DATABASE_URL: "" } },
  { label: "the secret resolves empty", env: { ENVIRONMENT: "test", DATABASE_URL: { get: () => Promise.resolve("") } } },
  { label: "the secret binding rejects on get", env: { ENVIRONMENT: "test", DATABASE_URL: { get: () => Promise.reject(new Error("secret missing")) } } },
];

const UNAUTHORIZED_HEADERS: readonly { label: string; headers: Record<string, string> }[] = [
  { label: "no identity headers", headers: {} },
  { label: "an empty X-User-Id", headers: identityHeaders("") },
  { label: "no X-User-Type", headers: { "X-User-Id": "user-a" } },
  { label: "an anonymous X-User-Type", headers: identityHeaders("user-a", { "X-User-Type": "anonymous" }) },
  { label: "a service X-User-Type", headers: identityHeaders("user-a", { "X-User-Type": "service" }) },
  { label: "raw bearer with forged identity", headers: { ...identityHeaders("user-a"), Authorization: "Bearer raw" } },
];

const UNAVAILABLE_CASES = OPERATIONS.flatMap((operation) =>
  UNAVAILABLE_ENVS.map((unavailable) => ({
    code: "USERS_UNAVAILABLE" as const,
    label: `${operation.method} ${operation.path} when ${unavailable.label}`,
    method: operation.method,
    path: operation.path,
    headers: identityHeaders("user-a"),
    env: unavailable.env,
  })));

const UNAUTHORIZED_CASES = OPERATIONS.flatMap((operation) =>
  UNAUTHORIZED_HEADERS.map((scenario) => ({
    code: "UNAUTHORIZED" as const,
    label: `${operation.method} ${operation.path} for ${scenario.label}`,
    method: operation.method,
    path: operation.path,
    headers: scenario.headers,
    env: TEST_ENV,
  })));

async function expectDefined(response: Response, code: UsersErrorCode): Promise<void> {
  const definition = USERS_ERROR_DEFS[code];
  expect(response.status).toBe(definition.status);
  const body = await response.json<{ defined: boolean; code: string; status: number; message: string; data: unknown }>();
  expect(body).toMatchObject({ defined: true, code, status: definition.status, message: definition.message });
  expect(definition.data.safeParse(body.data).success).toBe(true);
}

async function request(method: string, path: string, headers: Record<string, string>, env: Env): Promise<Response> {
  return await createUsersApp().request(path, { method, headers }, env);
}

describe("users entry refusal envelopes", () => {
  it.each([...UNAVAILABLE_CASES, ...UNAUTHORIZED_CASES])(
    "answers $label with $code",
    async ({ method, path, headers, env, code }) => {
      const response = await request(method, path, headers, env);
      await expectDefined(response, code);
    },
  );
});

describe("users entry 400 envelopes", () => {
  it("answers an over-long Idempotency-Key on POST save with IDEMPOTENCY_KEY_INVALID", async () => {
    const headers = identityHeaders("user-a", {
      "content-type": "application/json",
      [IDEMPOTENCY_KEY_HEADER]: "k".repeat(IDEMPOTENCY_KEY_MAX_LENGTH + 1),
    });
    const response = await createUsersApp().request(SAVED_ROUTES, { method: "POST", headers }, TEST_ENV);
    await expectDefined(response, "IDEMPOTENCY_KEY_INVALID");
  });

  it("keeps oRPC's own 400 BAD_REQUEST outside the contract error registry", async () => {
    const app = createUsersApp({ makePrisma: () => fakeUsersPrisma().prisma });
    const headers = identityHeaders("user-a", { "content-type": "application/json" });
    const response = await app.request(SAVED_ROUTES, { method: "POST", headers, body: "{}" }, TEST_ENV);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "BAD_REQUEST" });
    expect(Object.keys(USERS_ERROR_DEFS)).not.toContain("BAD_REQUEST");
  });
});
