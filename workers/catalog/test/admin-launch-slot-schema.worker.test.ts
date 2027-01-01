import { describe, expect, it, vi } from "vitest";
import { env, fixture, headers, path, payload } from "./admin-launch-slot-fixture";

describe("launch-slot request", () => {
  it.each(["text/plain", "application/jsonp", ""])("checks media type %s before size", async (type) => {
    const f = fixture();
    const res = await f.app.request(path, { method: "POST", headers: { ...headers, "content-type": type }, body: "x".repeat(5000) }, env);
    expect(res.status).toBe(415);
    expect(f.resolveDb).not.toHaveBeenCalled();
  });

  it.each([undefined, "{private", "x".repeat(4096)])("rejects missing or malformed body %#", async (body) => {
    const f = fixture();
    const res = await f.app.request(path, { method: "POST", headers, body }, env);
    expect(res.status).toBe(422);
    expect(await res.text()).not.toContain("private");
    expect(f.acquirePrisma).not.toHaveBeenCalled();
  });

  it("refuses a declared oversized body", async () => {
    const f = fixture();
    const request = new Request("https://example.org" + path, { method: "POST", headers, body: JSON.stringify(payload) });
    request.headers.set("content-length", "4097");
    expect((await f.app.fetch(request, env)).status).toBe(413);
    expect(f.resolveDb).not.toHaveBeenCalled();
  });

  it("cancels a chunked stream at byte 4097", async () => {
    const f = fixture();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(4096)); c.enqueue(new Uint8Array(1)); }, cancel });
    expect((await f.app.request(path, { method: "POST", headers, body }, env)).status).toBe(413);
    expect(cancel).toHaveBeenCalledOnce();
    expect(f.acquirePrisma).not.toHaveBeenCalled();
  });

  it("accepts exactly 4096 bytes split across chunks", async () => {
    const f = fixture();
    const bytes = new TextEncoder().encode(JSON.stringify(payload).padEnd(4096));
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes.slice(0, 5)); c.enqueue(bytes.slice(5)); c.close(); } });
    expect((await f.app.request(path, { method: "POST", headers, body }, env)).status).toBe(200);
    expect(f.run).toHaveBeenCalledOnce();
  });

});

describe("launch-slot schema", () => {
  it.each([null, [], "private", {}, ...[
    { schemaVersion: "1" }, { reason: undefined }, { other: "private" }, { ["__proto__"]: "private" }, { requestedBy: 9 },
    { utcDay: "2026-02-29" }, { utcDay: 20261228 }, { slot: "d" }, { expectedAttempt: "1" },
    { expectedAttempt: 0 }, { expectedAttempt: -1 }, { expectedAttempt: 1.5 }, { expectedAttempt: 2 ** 53 },
    { reason: "" }, { reason: 9 }, { reason: "x".repeat(281) }, { reason: "a\nb" }, { reason: "\x7f" },
    { requestedBy: "" }, { requestedBy: "x".repeat(101) }, { requestedBy: "a/b" }, { requestedBy: "ops\n" },
    { requestedAt: "2026-02-29T00:00:00Z" }, { requestedAt: "2026-12-28T08:17:00+00:00" },
    { workflowRunId: "" }, { workflowRunId: null }, { workflowRunId: "a b" }, { workflowRunId: "x".repeat(201) },
    { idempotencyKey: payload.idempotencyKey + "-r1" }, { idempotencyKey: "launch-2026-12-28-b" },
  ].map((change) => ({ ...payload, ...change }))])("rejects invalid JSON value %# before DB", async (value) => {
    const f = fixture();
    const res = await f.post(value);
    expect(res.status).toBe(422);
    expect(await res.text()).not.toContain("private");
    expect(f.resolveDb).not.toHaveBeenCalled();
    expect(f.acquirePrisma).not.toHaveBeenCalled();
  });

  it("accepts attempt two without an optional workflow id", async () => {
    const f = fixture();
    const res = await f.post({ ...payload, workflowRunId: undefined, expectedAttempt: 2, idempotencyKey: payload.idempotencyKey + "-r2" });
    expect(res.status).toBe(200);
    expect(f.run).toHaveBeenCalledOnce();
  });
});
