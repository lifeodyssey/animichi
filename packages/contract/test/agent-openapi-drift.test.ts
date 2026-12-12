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
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TURN_IN_FLIGHT_CAUSES } from "@animichi/contract/turn-idempotency";
import { emitAgentOpenApi } from "../scripts/emit-openapi.js";

const DOCUMENT_PATH = new URL("../agent-openapi.json", import.meta.url);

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

  it("publishes the x-turn-id header parameter on POST /v1/chat", () => {
    const operation = emitAgentOpenApi().paths["/v1/chat"]?.post;
    const parameter = operation?.parameters?.[0];
    expect(parameter?.name).toBe("x-turn-id");
    expect(parameter?.in).toBe("header");
    expect(parameter?.required).toBe(false);
    expect(parameter?.schema).toStrictEqual({ type: "string", maxLength: 200 });
  });

  it("publishes the documented response statuses on POST /v1/chat", () => {
    const operation = emitAgentOpenApi().paths["/v1/chat"]?.post;
    expect(Object.keys(operation?.responses ?? {}).sort()).toStrictEqual(["200", "202", "403", "404", "409", "422"]);
    expect(operation?.responses["200"]).toStrictEqual({ description: "Successful response" });
    expect(operation?.description).toContain("idempotency");
    expect(operation?.description).toContain("selection_refused");
    for (const cause of Object.values(TURN_IN_FLIGHT_CAUSES)) expect(operation?.description).toContain(cause);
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
