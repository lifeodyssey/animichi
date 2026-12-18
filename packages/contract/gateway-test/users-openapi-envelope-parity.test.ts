/**
 * SUT: the parity between the published Users OpenAPI `401`/`503` response
 * schemas and the envelopes the wire actually carries. Two producers answer
 * those statuses at `/v1/users/saved-routes`: the edge gateway itself in its
 * nested `{ error: { code, ... } }` envelope (`workers/api`), and the users
 * service in its defined oRPC envelope (`workers/users`). This suite drives
 * the REAL gateway app and the REAL users app into each rejection and
 * validates the exact response JSON against the committed document's schema —
 * strictly, under the `oneOf` rule that exactly one branch may match.
 */
import { describe, expect, it } from "vitest";
import usersOpenApi from "../users-openapi.json";
import { createWorkerApp } from "../../../workers/api/src/app.ts";
import { stubCtx } from "../../../workers/api/test/doubles/entry-env.ts";
import { createUsersApp } from "../../../workers/users/src/index.ts";

const BASE = "/v1/users/saved-routes";
const ROUTE_ID = "00000000-0000-4000-8000-00000000000a";

const OPERATIONS = [
  { name: "list", method: "GET", path: BASE, template: "/v1/users/saved-routes", methodKey: "get" },
  { name: "save", method: "POST", path: BASE, template: "/v1/users/saved-routes", methodKey: "post" },
  { name: "delete", method: "DELETE", path: `${BASE}/${ROUTE_ID}`, template: "/v1/users/saved-routes/{id}", methodKey: "delete" },
] as const;

type AuthVerdict =
  | { ok: false; reason: "absent" }
  | { ok: false; reason: "unverifiable"; detail: string }
  | { ok: true; userId: string; userType: "human" };

function gateway(verdict: AuthVerdict) {
  return createWorkerApp({ authenticate: () => Promise.resolve(verdict) });
}

const GATEWAY_ROWS = OPERATIONS.flatMap((operation) => [
  {
    label: `${operation.method} gateway 401 (absent bearer)`,
    produce: () => gateway({ ok: false, reason: "absent" })
      .request(operation.path, { method: operation.method }, {}, stubCtx),
    operation,
    status: 401,
  },
  {
    label: `${operation.method} gateway 503 (unverifiable credential)`,
    produce: () => gateway({ ok: false, reason: "unverifiable", detail: "jwks" })
      .request(operation.path, { method: operation.method }, {}, stubCtx),
    operation,
    status: 503,
  },
]);

const WRITE_OPERATIONS = OPERATIONS.filter((operation) => operation.method !== "GET");

const OUTAGE_ROWS = WRITE_OPERATIONS.map((operation) => ({
  label: `${operation.method} gateway 503 (write-limiter outage)`,
  produce: () => gateway({ ok: true, userId: "u1", userType: "human" })
    .request(operation.path, { method: operation.method }, {}, stubCtx),
  operation,
  status: 503,
}));

const USERS_ROWS = OPERATIONS.flatMap((operation) => [
  {
    label: `${operation.method} users direct 401 (missing edge identity)`,
    produce: () => createUsersApp()
      .request(operation.path, { method: operation.method }, { ENVIRONMENT: "test", DATABASE_URL: "postgresql://fake" }),
    operation,
    status: 401,
  },
  {
    label: `${operation.method} users direct 503 (unreachable database)`,
    produce: () => createUsersApp()
      .request(operation.path, { method: operation.method, headers: { "x-user-id": "u1", "x-user-type": "human" } }, { ENVIRONMENT: "test" }),
    operation,
    status: 503,
  },
]);

interface WireSchema {
  readonly additionalProperties?: boolean;
  readonly const?: unknown;
  readonly enum?: readonly unknown[];
  readonly oneOf?: readonly WireSchema[];
  readonly properties?: Record<string, WireSchema>;
  readonly required?: readonly string[];
  readonly type?: string;
}

const TYPE_CHECKS: Record<string, (value: unknown) => boolean> = {
  object: (value) => typeof value === "object" && value !== null,
  string: (value) => typeof value === "string",
  number: (value) => typeof value === "number",
  boolean: (value) => typeof value === "boolean",
};

function unionPassed(schema: WireSchema, value: unknown): boolean {
  const matches = schema.oneOf?.filter((branch) => schemaAccepts(branch, value)) ?? [];
  return matches.length === 1;
}

function propertiesAccepted(schema: WireSchema, value: object): boolean {
  return Object.entries(schema.properties ?? {}).every(([name, branch]) =>
    !(name in value) || schemaAccepts(branch, (value as Record<string, unknown>)[name]));
}

/** `additionalProperties: false` seals an object shape: a field the schema does not declare rejects the value. */
function additionalAbsent(schema: WireSchema, value: object): boolean {
  if (schema.additionalProperties !== false) return true;
  return Object.keys(value).every((name) => schema.properties !== undefined && name in schema.properties);
}

function requiredPresent(schema: WireSchema, value: object): boolean {
  return (schema.required ?? []).every((name) => name in value);
}

/** Strict subset validation (type/const/enum/required/properties/oneOf) for the committed document's error schemas. */
function schemaAccepts(schema: WireSchema, value: unknown): boolean {
  const constituents = [
    schema.const === undefined || value === schema.const,
    schema.enum === undefined || schema.enum.includes(value),
    schema.type === undefined || TYPE_CHECKS[schema.type]?.(value) === true,
    schema.oneOf === undefined || unionPassed(schema, value),
  ];
  if (!constituents.every(Boolean) || schema.type !== "object") return constituents.every(Boolean);
  const objectValue = value as object;
  return propertiesAccepted(schema, objectValue) && requiredPresent(schema, objectValue) && additionalAbsent(schema, objectValue);
}

interface PublishedOperation {
  readonly responses?: Record<string, { readonly content?: Record<string, { readonly schema?: WireSchema }> }>;
}

function publishedOperations(template: string): Record<string, PublishedOperation> {
  const item: unknown = usersOpenApi.paths[template as keyof typeof usersOpenApi.paths];
  return item as Record<string, PublishedOperation>;
}

function responseSchema(operation: (typeof OPERATIONS)[number], status: number): WireSchema {
  const response = publishedOperations(operation.template)[operation.methodKey]?.responses?.[String(status)];
  const schema = response?.content?.["application/json"]?.schema;
  expect(schema, `${operation.method} ${operation.path} documents a ${String(status)} response`).toBeDefined();
  if (schema === undefined) throw new Error(`${operation.method} ${operation.path} documents no ${String(status)} schema`);
  return schema;
}

describe("saved-routes 401/503 wire parity with the published OpenAPI schemas", () => {
  it.each([...GATEWAY_ROWS, ...OUTAGE_ROWS, ...USERS_ROWS])(
    "validates $label against the published schema",
    async ({ produce, operation, status }) => {
      const response = await produce();
      expect(response.status).toBe(status);
      expect(schemaAccepts(responseSchema(operation, status), await response.json())).toBe(true);
    },
  );

  it.each(GATEWAY_ROWS)(
    "rejects $label when a shape no producer answers adds a field",
    async ({ produce, operation, status }) => {
      const body = (await (await produce()).json<object>()) as Record<string, unknown>;
      const padded = { ...body, stack: "Error: a shape the edge never answers" };
      expect(schemaAccepts(responseSchema(operation, status), padded)).toBe(false);
      const innerPadded = { error: { ...(body.error as object), retry_after_seconds: 60 } };
      expect(schemaAccepts(responseSchema(operation, status), innerPadded)).toBe(false);
    },
  );

  it.each(OUTAGE_ROWS)(
    "pins a write-limiter outage to a real edge code: $label",
    async ({ produce, status }) => {
      const body = await (await produce()).json<{ error: { code: string } }>();
      expect(status).toBe(503);
      expect(body.error.code).toBe("rate_limit_unavailable");
    },
  );
});
