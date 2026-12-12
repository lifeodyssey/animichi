/**
 * Emit an OpenAPI 3.1 JSON spec from the Catalog oRPC contract.
 *
 * Output: packages/contract/openapi.json — the published catalog spec,
 * compat-gated by `vet:baseline` / `vet:openapi`.
 *
 * Run: npm run emit:openapi
 *
 * This module performs NO filesystem or stdout writes on import: every write
 * is guarded behind `process.argv[1] === fileURLToPath(import.meta.url)`
 * (following `emit-tool-schemas.ts`), so `test/agent-openapi-drift.test.ts`
 * can import `emitAgentOpenApi` and compare the committed document against a
 * fresh emission without the import itself overwriting the file first.
 */

import { dirname, join } from "node:path";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { OpenAPIGenerator } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import type { AgentPath } from "../src/agent-paths.js";
import { AGENT_PATHS } from "../src/agent-paths.js";
import { catalogContract } from "../src/contract.js";
import type { ApiDocument, WireOperation, WireParameter } from "../src/operation-set.js";
import {
  TURN_ID_HEADER,
  TURN_ID_MAX_CHARS,
  TURN_ID_OPENAPI_DESCRIPTION,
  TURN_ID_RESPONSES,
} from "../src/turn-idempotency.js";
import { usersContract } from "../src/users-contract.js";

const generator = new OpenAPIGenerator({
  schemaConverters: [new ZodToJsonSchemaConverter()],
});

type Contract = Parameters<OpenAPIGenerator["generate"]>[0];
type GenerateOptions = Parameters<OpenAPIGenerator["generate"]>[1];

type GeneratedSpec = Awaited<ReturnType<typeof generator.generate>>;

function describeEmission(contract: Contract, spec: GeneratedSpec): void {
  const methods = Object.keys(contract);
  const schemas = Object.keys(spec.components?.schemas ?? {});
  process.stdout.write(`Methods: ${methods.join(", ")}\n`);
  process.stdout.write(`Schemas: ${schemas.join(", ") || "(inlined)"}\n`);
}

function resolveOutPath(filename: string): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", filename);
}

function writeSpec(spec: object, filename: string): void {
  const outPath = resolveOutPath(filename);
  writeFileSync(outPath, `${JSON.stringify(spec, null, 2)}\n`, "utf8");
  process.stdout.write(`Wrote ${outPath}\n`);
}

async function emitOpenApi(
  contract: Contract,
  filename: string,
  options: GenerateOptions,
): Promise<void> {
  const spec = await generator.generate(contract, options);
  writeSpec(spec, filename);
  describeEmission(contract, spec);
}

// The Agent boundary document: emitted from the AGENT_PATHS inventory
// (CONTRACT-1 #938), the same inventory the edge route tables reference.
function agentOperation(entry: AgentPath): WireOperation {
  return {
    summary: entry.summary,
    ...(entry.runtime ? { "x-runtime": entry.runtime } : {}),
    ...(entry.method === "POST" && entry.path === "/v1/chat"
      ? { description: chatTurnIdempotency().description, parameters: chatTurnIdempotency().parameters, responses: chatTurnIdempotency().responses }
      : { responses: { "200": { description: "Successful response" } } }),
  };
}

/**
 * The published `x-turn-id` idempotency metadata of `POST /v1/chat` (issue
 * #2001), composed HERE at emit time — never inside `agent-paths.ts`, whose
 * runtime readers must not drag this prose into the Worker bundle. Every
 * string is derived from `src/turn-idempotency.ts`, the machine-readable copy
 * the `workers/api` parity tests verify against the live implementation.
 *
 * Strictly additive for `vet:baseline`: a description, an OPTIONAL header
 * parameter, and `202`/`4xx` responses (no `requestBody` — declaring it
 * required would read as the breaking `request-body-required` change).
 */
function chatTurnIdempotency(): Pick<WireOperation, "description" | "parameters" | "responses"> {
  const parameter: WireParameter = {
    name: TURN_ID_HEADER,
    in: "header",
    required: false,
    schema: { type: "string", maxLength: TURN_ID_MAX_CHARS },
    description: "Optional idempotency key for the turn: resubmitting the same key in the same session replays the original turn instead of opening a second one.",
  };
  return {
    description: TURN_ID_OPENAPI_DESCRIPTION,
    parameters: [parameter],
    responses: chatResponses(),
  };
}

function chatResponses(): WireOperation["responses"] {
  const responses: Record<string, { description: string }> = {};
  for (const [status, description] of Object.entries(TURN_ID_RESPONSES)) responses[status] = { description };
  return responses;
}

/**
 * The complete Agent boundary document, purely as data (issue #2001):
 * importing this module MUST NOT write anything, so the drift test can
 * compare `${JSON.stringify(emitAgentOpenApi(), null, 2)}\n` byte-identically
 * against the committed `agent-openapi.json`.
 */
export function emitAgentOpenApi(): ApiDocument {
  const paths: ApiDocument["paths"] = {};
  for (const entry of AGENT_PATHS) paths[entry.path] = { [entry.method.toLowerCase()]: agentOperation(entry) };
  return {
    openapi: "3.1.0",
    info: { title: "Animichi Agent Service", version: "0.1.0" },
    paths,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await emitOpenApi(catalogContract, "openapi.json", {
    info: {
      title: "Animichi Catalog Service",
      version: "0.1.0",
      description:
        "Read methods of the TS Catalog service, consumed by the TS agent tier in the edge worker and by apps/web.",
    },
  });

  // The Users document is emitted from the complete users service contract —
  // the same object the Users worker's `implement(usersContract)` router mounts.
  // A phantom procedure (present in the contract but absent from the mounted
  // router) would still surface here, so the Users-side parity check in
  // workers/users/test/operation-parity.worker.test.ts is what closes that gap.
  await emitOpenApi(usersContract, "users-openapi.json", {
    info: {
      title: "Animichi Users Service",
      version: "0.1.0",
      description: "User-domain routes of the TS Users service, consumed by apps/web.",
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      },
    },
  });

  writeSpec(emitAgentOpenApi(), "agent-openapi.json");
  process.stdout.write("Agent methods: " + AGENT_PATHS.map((entry) => `${entry.method} ${entry.path}`).join(", ") + "\n");
}
