/**
 * The committed `agent-openapi.json` drift gate (issue #2001).
 *
 * SUT: `scripts/emit-openapi.ts`'s pure `emitAgentOpenApi()` and the committed
 * document. `scripts/local-gates/contract-drift.sh` covers `openapi.json` and
 * `users-openapi.json` only, so the Agent document regenerates its own check
 * here: the committed file must be byte-identical to a fresh emission, and
 * importing the emitter module must write NOTHING — otherwise the import
 * itself would overwrite the file before it is read and the comparison would
 * pass vacuously.
 *
 * test-type: unit.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TURN_IN_FLIGHT_CAUSES } from "@animichi/contract/turn-idempotency";
import { emitAgentOpenApi } from "../scripts/emit-openapi.js";

const DOCUMENT_PATH = new URL("../agent-openapi.json", import.meta.url);
const chat = emitAgentOpenApi().paths["/v1/chat"]?.post;
assert.ok(chat, "POST /v1/chat is missing from the Agent OpenAPI document");

describe("the committed agent OpenAPI document", () => {
  it("is byte-identical to a fresh emission", () => {
    expect(readFileSync(DOCUMENT_PATH, "utf8")).toBe(`${JSON.stringify(emitAgentOpenApi(), null, 2)}\n`);
  });

  it("imports without writing files or printing CLI output", () => {
    const probe = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      fs.writeFileSync = () => { throw new Error('emitter wrote a file on import'); };
      syncBuiltinESMExports();
      await import('./scripts/emit-openapi.ts');
    `;
    const output = execFileSync(process.execPath, ["--import", "tsx", "-e", probe],
      { cwd: new URL("..", import.meta.url), encoding: "utf8" });
    expect(output).toBe("");
  });

  it("keeps every other operation on the successful-response shape", () => {
    const otherPaths = Object.entries(emitAgentOpenApi().paths).filter(([path]) => path !== "/v1/chat");
    for (const [, item] of otherPaths) {
      for (const operation of Object.values(item)) {
        expect(Object.keys(operation.responses)).toStrictEqual(["200"]);
      }
    }
  });
});

describe("POST /v1/chat idempotency", () => {
  it("publishes both optional replay headers", () => {
    const turn = chat.parameters?.find(({ name }) => name === "x-turn-id");
    const session = chat.parameters?.find(({ name }) => name === "x-session-id");
    expect(turn).toMatchObject({ in: "header", required: false, schema: { type: "string", maxLength: 200 } });
    expect(turn?.description).toContain("Trim leading and trailing whitespace before validating and sending");
    expect(session).toMatchObject({ in: "header", required: false, schema: { type: "string", format: "uuid" } });
    expect(session?.description).toContain("before the initial POST");
    expect(session?.description).toContain("reuse it on retries");
  });

  it("describes when each replay response status applies", () => {
    expect(Object.keys(chat.responses).sort()).toStrictEqual(["200", "202", "403", "404", "409", "422"]);
    expect(chat.responses["200"]?.description).toBe("Successful response");
    expect(chat.description).toContain("idempotency");
    expect(chat.description).toContain("selection_refused");
    expect(chat.description).toContain("resumes it when the execution lane is idle");
    for (const cause of Object.values(TURN_IN_FLIGHT_CAUSES)) expect(chat.description).toContain(cause);
  });
});

describe("POST /v1/chat response metadata", () => {
  it("describes the successful chat stream and its replay headers", () => {
    const response = chat.responses["200"];
    expect(response?.content?.["text/event-stream"]?.schema).toStrictEqual({ type: "string" });
    expect(response?.headers).toMatchObject({
      "x-session-id": { required: true, schema: { type: "string", format: "uuid" } },
      "x-operation-id": { required: false, schema: { type: "string" } },
      "x-vercel-ai-ui-message-stream": { required: true, schema: { type: "string", enum: ["v1"] } },
    });
  });

  it("publishes the queued model turn's JSON body and session header", () => {
    const response = chat.responses["202"];
    expect(response?.headers).toHaveProperty("x-session-id", chat.responses["200"]?.headers?.["x-session-id"]);
    expect(response?.content?.["application/json"]?.schema).toStrictEqual({
      type: "object",
      required: ["session_id", "run_id", "operation_id", "streaming"],
      properties: {
        session_id: { type: "string", format: "uuid" },
        run_id: { type: "string" },
        operation_id: { type: "string" },
        streaming: { type: "boolean", enum: [false] },
      },
    });
  });
});

it.each([
  ["403", "error", { type: "object", required: ["code"], properties: { code: { type: "string" } } }],
  ["404", "detail", { type: "string" }],
  ["409", "error", { type: "object", required: ["code"], properties: { code: { enum: ["turn_in_flight", "selection_refused"] } } }],
  ["422", "detail", { type: "string" }],
] as const)("publishes the %s JSON body with %s", (status, property, schema) => {
  expect(chat.responses[status]).toMatchObject({
    content: { "application/json": { schema: { type: "object", required: [property], properties: { [property]: schema } } } },
  });
});
