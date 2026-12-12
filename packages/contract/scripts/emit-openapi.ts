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
import type { ApiDocument, WireOperation, WireParameter, WireResponse, WireSchema } from "../src/operation-set.js";
import {
  CHAT_SESSION_ID_DESCRIPTION,
  CHAT_SESSION_ID_HEADER,
  MODEL_REPLAY_OUTCOMES,
  SELECTION_REPLAY_OUTCOMES,
  TURN_ID_HEADER,
  TURN_ID_HEADER_DESCRIPTION,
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
      ? chatTurnIdempotency()
      : { responses: { "200": { description: "Successful response" } } }),
  };
}

const STRING = { type: "string" } as const;
const SESSION_UUID = { type: "string", format: "uuid" } as const;
const RESPONSE_SESSION = { required: true, schema: SESSION_UUID, description: "UUID of the conversation that owns the turn." };

function optionalHeader(name: string, schema: WireSchema, description: string): WireParameter {
  return { name, in: "header", required: false, schema, description };
}

/** Compose the public retry metadata here so the Worker's route inventory stays import-free. */
function chatTurnIdempotency(): Pick<WireOperation, "description" | "parameters" | "responses"> {
  return {
    description: TURN_ID_OPENAPI_DESCRIPTION,
    parameters: [
      optionalHeader(TURN_ID_HEADER, { ...STRING, maxLength: TURN_ID_MAX_CHARS }, TURN_ID_HEADER_DESCRIPTION),
      optionalHeader(CHAT_SESSION_ID_HEADER, SESSION_UUID, CHAT_SESSION_ID_DESCRIPTION),
    ],
    responses: chatResponses(),
  };
}

function chatStreamResponse(): WireResponse {
  const [sessionHeader, operationHeader, streamHeader] = MODEL_REPLAY_OUTCOMES.replayed.headers;
  return {
    description: TURN_ID_RESPONSES["200"],
    content: { [MODEL_REPLAY_OUTCOMES.replayed.contentType]: { schema: STRING } },
    headers: {
      [sessionHeader]: RESPONSE_SESSION,
      [operationHeader]: { required: false, schema: STRING, description: "Operation ID. Present on model streams only." },
      [streamHeader]: { required: true, schema: { ...STRING, enum: ["v1"] }, description: "UI message stream protocol version." },
    },
  };
}

function jsonResponse(status: keyof typeof TURN_ID_RESPONSES, schema: WireSchema): WireResponse {
  return { description: TURN_ID_RESPONSES[status], content: { "application/json": { schema } } };
}

function objectSchema(properties: Record<string, WireSchema>, required = Object.keys(properties)): WireSchema {
  return { type: "object", required, properties };
}

function queuedResponse(): WireResponse {
  const schema = objectSchema({ session_id: SESSION_UUID, run_id: STRING, operation_id: STRING,
    streaming: { type: "boolean", enum: [false] } });
  return { ...jsonResponse("202", schema), headers: { [CHAT_SESSION_ID_HEADER]: RESPONSE_SESSION } };
}

function modelRefusalResponse(): WireResponse {
  const data = objectSchema({ quota_resets_at: { ...STRING, format: "date-time" } });
  const error = objectSchema({ code: STRING, message: STRING, action: STRING, reason: STRING, data }, ["code"]);
  return jsonResponse("403", objectSchema({ error }));
}

function conflictResponse(): WireResponse {
  const { pending, void: refused } = SELECTION_REPLAY_OUTCOMES;
  const code = { ...STRING, enum: [pending.wireCode, refused.wireCode] };
  return jsonResponse("409", objectSchema({ error: objectSchema({ code, message: STRING }, ["code"]) }));
}

function chatResponses(): WireOperation["responses"] {
  return {
    "200": chatStreamResponse(),
    "202": queuedResponse(),
    "403": modelRefusalResponse(),
    "404": jsonResponse("404", objectSchema({ detail: STRING })),
    "409": conflictResponse(),
    "422": jsonResponse("422", objectSchema({ detail: STRING })),
  };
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
