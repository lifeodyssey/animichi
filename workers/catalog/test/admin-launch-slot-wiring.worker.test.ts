import { describe, expect, it } from "vitest";
import { productionLaunchDependencies, runManualLaunchAttempt } from "../src/scheduled/launch-catalog";
import { env, epoch, executed, fixture, headers, path, payload } from "./admin-launch-slot-fixture";

const scan = { runId: payload.idempotencyKey, batch: "A", works: ["259"], missing: 6 } as const;

describe("launch-slot execution", () => {
  it.each([
    [{ utcDay: "2026-12-27", idempotencyKey: "launch-2026-12-27-a" }, "utc_day_mismatch", 422],
    [{ slot: "c", idempotencyKey: "launch-2026-12-28-c" }, "attempt_invalid", 422],
    [{ expectedAttempt: 10, idempotencyKey: "launch-2026-12-28-a-r10" }, "manual_attempt_limit", 429],
  ] as const)("audits refusal %j exactly once before storage", async (change, reason, status) => {
    const f = fixture();
    const res = await f.post({ ...payload, ...change });
    expect(res.status).toBe(status);
    expect(f.resolveDb).not.toHaveBeenCalled();
    expect(f.acquirePrisma).not.toHaveBeenCalled();
    expect(f.lines).toHaveLength(1);
    expect(JSON.parse(f.lines[0] ?? "")).toMatchObject({ event: "catalog_launch_slot", source: "manual",
      outcome: "refused", requestedBy: payload.requestedBy, workflowRunId: payload.workflowRunId, reason });
    expect(f.lines.join()).not.toContain(payload.reason);
  });

  it("awaits the runner and settlement on the same connection with request cancellation and admission", async () => {
    const f = fixture();
    f.run.mockResolvedValue({ ...executed, scan });
    const request = new Request("https://example.org" + path, { method: "POST", headers, body: JSON.stringify(payload) });
    const res = await f.app.fetch(request, env);
    expect(res.status).toBe(200);
    expect(f.acquirePrisma).toHaveBeenCalledWith("postgresql://db.example/catalog");
    const args = f.run.mock.calls[0];
    expect(args?.[0]).toBe(f.query);
    expect(args?.[1]).toBe(f.store);
    expect(args?.[2].egressSigningKey).toBe(env.INGEST_SIGNING_KEY);
    expect(args?.[2].signal).toBe(request.signal);
    expect(args?.[2].reserveWork).toBeTypeOf("function");
    expect(args?.[3].telemetry).toBe(f.telemetry);
    expect(args?.[4]).toEqual({
      environment: "production", mode: "launch-first-fill", utcDay: payload.utcDay, slot: "a",
      expectedAttempt: 1, requestedBy: payload.requestedBy, workflowRunId: payload.workflowRunId,
    });
    expect(f.settle.mock.calls[0]?.[0]).toBe(f.query);
    expect(f.settle.mock.calls[0]?.slice(1)).toEqual([f.telemetry, f.store, scan, 7, 0]);
    expect(f.settle).toHaveBeenCalledBefore(f.dispose);
    expect(f.dispose).toHaveBeenCalledOnce();
  });

});

describe("launch-slot settlement", () => {
  it("omits settlement without a scan", async () => {
    const f = fixture();
    expect((await f.post()).status).toBe(200);
    expect(f.settle).not.toHaveBeenCalled();
    expect(f.dispose).toHaveBeenCalledOnce();
  });

  it("respects disabled telemetry even with a scan", async () => {
    const f = fixture({ launchDeps: { ...productionLaunchDependencies(), nowMs: () => epoch, telemetry: null } });
    f.run.mockResolvedValue({ ...executed, scan });
    expect((await f.post()).status).toBe(200);
    expect(f.settle).not.toHaveBeenCalled();
  });

  it("uses the core observation once for a valid no-op", async () => {
    const lines: string[] = [];
    const telemetry = { environment: "production" as const, sink: (line: string) => { lines.push(line); } };
    const launchDeps = { ...productionLaunchDependencies(), telemetry, nowMs: () => epoch, verifyWorks: () => Promise.resolve(new Set<string>()) };
    const f = fixture({ launchDeps, runManual: runManualLaunchAttempt });
    const res = await f.post({ ...payload, slot: "b", expectedAttempt: 2, idempotencyKey: "launch-2026-12-28-b-r2" });
    expect(res.status).toBe(409);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({ reason: "prior_batch_incomplete", requestedBy: "ops[bot]" });
    expect(lines.join()).not.toContain(payload.reason);
  });

  it("disposes and redacts thrown errors", async () => {
    const f = fixture();
    f.run.mockRejectedValue(new Error("https://private.example"));
    const res = await f.post();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ reason: "unexpected_error" });
    expect(f.dispose).toHaveBeenCalledOnce();
  });
});
