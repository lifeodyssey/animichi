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
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { emitAgentOpenApi } from "../scripts/emit-openapi.js";

const DOCUMENT_PATH = new URL("../agent-openapi.json", import.meta.url);

describe("the committed agent OpenAPI document", () => {
  it("is byte-identical to a fresh emission", () => {
    expect(readFileSync(DOCUMENT_PATH, "utf8")).toBe(`${JSON.stringify(emitAgentOpenApi(), null, 2)}\n`);
  });

  it("importing the emitter module in a fresh process writes nothing", () => {
    // A blank first byte would be destroyed by any write at module scope, so
    // corrupting and restoring inside one assertion is the only meaningful
    // direction: flip the bytes, import the module in a child process, and
    // the corrupted content must still be there when the import finishes.
    const committed = readFileSync(DOCUMENT_PATH, "utf8");
    const probe = `${committed.slice(1)} `;
    try {
      writeFileSync(DOCUMENT_PATH, probe, "utf8");
      execFileSync("node", ["--import", "tsx", "-e", "await import('./scripts/emit-openapi.ts')"],
        { cwd: new URL("..", import.meta.url), stdio: "pipe" });
      expect(readFileSync(DOCUMENT_PATH, "utf8")).toBe(probe);
    } finally {
      writeFileSync(DOCUMENT_PATH, committed, "utf8");
    }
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
    expect(operation?.description).toContain("idempotency");
  });

  it("keeps every other operation on the successful-response shape", () => {
    for (const [path, item] of Object.entries(emitAgentOpenApi().paths)) {
      if (path === "/v1/chat") continue;
      for (const operation of Object.values(item)) {
        expect(Object.keys(operation.responses)).toStrictEqual(["200"]);
      }
    }
  });
});
