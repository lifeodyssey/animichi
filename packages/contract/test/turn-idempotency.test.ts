/**
 * The published `x-turn-id` machine-readable semantics (issue #2001).
 *
 * SUT: `src/turn-idempotency.ts` as a module — its import shape (strictly
 * erasable, import-free, so `workers/api`'s plain `node --test` admission
 * tests can read it) and the consistency of the tables the OpenAPI emitter
 * and the workers/api parity tests both consume.
 *
 * test-type: unit.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MODEL_DIGEST_FIELDS,
  MODEL_REPLAY_OUTCOMES,
  OWNERSHIP_REFUSAL,
  SELECTION_DIGEST_FIELDS,
  SELECTION_REPLAY_OUTCOMES,
  TURN_ID_HEADER,
  TURN_ID_MAX_CHARS,
  TURN_ID_NORMALIZATION,
  TURN_ID_OPENAPI_DESCRIPTION,
  TURN_ID_RESPONSES,
  TURN_ID_SCOPE,
  TURN_IN_FLIGHT_CAUSES,
  VOID_REPLAY_FALLBACK,
  VOID_REPLAY_REASONS,
} from "../src/turn-idempotency.js";

describe("the turn-idempotency module shape", () => {
  const source = readFileSync(new URL("../src/turn-idempotency.ts", import.meta.url), "utf8");

  it("declares no imports at all, so plain node --test loads it without tsx", () => {
    expect(source).not.toMatch(/^[ \t]*(?:import|export)\s+(?!type[\s{*])[^;]*?\bfrom\s*["']/m);
    expect(source).not.toMatch(/^[ \t]*import\s*["']/m);
  });

  it("is strictly erasable TypeScript: no enum and no namespace", () => {
    expect(source).not.toMatch(/\benum\s/);
    expect(source).not.toMatch(/\bnamespace\s/);
  });
});

describe("the documented key semantics", () => {
  it("names the x-turn-id header with its 200-character bound", () => {
    expect(TURN_ID_HEADER).toBe("x-turn-id");
    expect(TURN_ID_MAX_CHARS).toBe(200);
    expect(TURN_ID_NORMALIZATION.trimmed).toBe(true);
    expect(TURN_ID_NORMALIZATION.blankCountsAsAbsent).toBe(true);
    expect(TURN_ID_NORMALIZATION.overlongRefusedStatus).toBe(422);
  });

  it("scopes keys per session shared across both turn kinds", () => {
    expect(TURN_ID_SCOPE.scopedPerSession).toBe(true);
    expect(TURN_ID_SCOPE.sharedAcrossKinds).toBe(true);
  });

  it("pins both digest field lists in their serialized order", () => {
    expect([...MODEL_DIGEST_FIELDS]).toStrictEqual(["payer", "text", "modelIdentity", "locale", "origin"]);
    expect([...SELECTION_DIGEST_FIELDS]).toStrictEqual(["payer", "selection"]);
  });
});

describe("the documented replay outcomes", () => {
  it("distinguishes the four named void reasons from the operation_refused fallback", () => {
    expect(VOID_REPLAY_REASONS.anonymous_quota_exhausted).toStrictEqual({ wireCode: "anon_quota_exhausted", carriesQuotaResetsAt: true });
    expect(VOID_REPLAY_REASONS.anonymous_budget_exhausted).toStrictEqual({ wireCode: "anon_budget_exhausted", carriesQuotaResetsAt: false });
    expect(VOID_REPLAY_REASONS.user_quota_exhausted).toStrictEqual({ wireCode: "user_quota_exhausted", carriesQuotaResetsAt: true });
    expect(VOID_REPLAY_REASONS.user_budget_exhausted).toStrictEqual({ wireCode: "user_budget_exhausted", carriesQuotaResetsAt: true });
    expect(VOID_REPLAY_FALLBACK.wireCode).toBe("operation_refused");
    expect(VOID_REPLAY_FALLBACK.carriesQuotaResetsAt).toBe(false);
  });

  it("publishes the model-turn replay statuses", () => {
    expect(MODEL_REPLAY_OUTCOMES.pending.status).toBe(202);
    expect(MODEL_REPLAY_OUTCOMES.replayed.status).toBe(200);
    expect(MODEL_REPLAY_OUTCOMES.void.status).toBe(403);
  });

  it("publishes the selection-turn replay statuses and wire codes", () => {
    expect(SELECTION_REPLAY_OUTCOMES.settled.status).toBe(200);
    expect(SELECTION_REPLAY_OUTCOMES.void).toStrictEqual({ status: 409, wireCode: "selection_refused" });
    expect(SELECTION_REPLAY_OUTCOMES.pending).toStrictEqual({ status: 409, wireCode: "turn_in_flight" });
  });

  it("documents the ownership refusal and the three distinct in-flight causes", () => {
    expect(OWNERSHIP_REFUSAL.status).toBe(404);
    expect(Object.keys(TURN_IN_FLIGHT_CAUSES).sort()).toStrictEqual(["blocked", "conflict", "selectionPending"]);
  });
});

describe("the published OpenAPI response table", () => {
  it("carries every status the POST /v1/chat operation documents", () => {
    expect(Object.keys(TURN_ID_RESPONSES).sort()).toStrictEqual(["200", "202", "403", "404", "409", "422"]);
  });

  it("quotes the machine-readable tables inside the emitted prose", () => {
    expect(TURN_ID_OPENAPI_DESCRIPTION).toContain("`x-turn-id`");
    expect(TURN_ID_OPENAPI_DESCRIPTION).toContain("200 characters");
    expect(TURN_ID_OPENAPI_DESCRIPTION).toContain([...MODEL_DIGEST_FIELDS].join(", "));
    expect(TURN_IN_FLIGHT_CAUSES.conflict).toContain("new key");
    expect(TURN_IN_FLIGHT_CAUSES.blocked).toContain("another turn");
    expect(TURN_IN_FLIGHT_CAUSES.selectionPending).toContain("selection turn");
  });
});
