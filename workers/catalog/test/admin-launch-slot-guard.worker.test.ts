import { describe, expect, it, vi } from "vitest";
import { env, epoch, fixture, headers, path, payload } from "./admin-launch-slot-fixture";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { catalogRequest } from "./catalog-request";

describe("launch-slot guard", () => {
  it.each(["", "Basic operator", "Bearer other", "Bearer operatoR"])("authenticates before parsing %s", async (authorization) => {
    const f = fixture();
    const res = await f.app.request(path, { method: "POST", headers: { authorization } }, env);
    expect(res.status).toBe(401);
    expect(f.resolveDb).not.toHaveBeenCalled();
    expect(f.acquirePrisma).not.toHaveBeenCalled();
  });

  it.each([undefined, ""])("refuses unconfigured token %s", async (token) => {
    const f = fixture();
    expect((await f.post(payload, { ...env, CATALOG_ADMIN_TOKEN: token })).status).toBe(401);
    expect(f.acquirePrisma).not.toHaveBeenCalled();
  });

  it.each(["GET", "PUT", "DELETE"])("rejects %s before the database middleware", async (method) => {
    const get = vi.fn(() => Promise.resolve("invalid"));
    const res = await catalogRequest(path, { method }, { ...env, DATABASE_URL: { get } });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
    expect(get).not.toHaveBeenCalled();
  });

  it("forbids a valid launch request with a Store token by default before resolving the database", async ({ onTestFinished }) => {
    vi.useFakeTimers({ now: epoch, toFake: ["Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const get = vi.fn(() => Promise.resolve("invalid"));
    const bindings = { ...env, DATABASE_URL: { get }, CATALOG_ADMIN_TOKEN: { get: () => Promise.resolve("operator") } };
    const res = await catalogRequest(path, { method: "POST", headers, body: JSON.stringify(payload) }, bindings);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
    expect(get).not.toHaveBeenCalled();
  });

  it.each([["staging", "launch-first-fill"], ["development", "launch-first-fill"], ["production", "normal"]] as const)(
    "checks %s and %s before content type", async (ENVIRONMENT, releaseMode) => {
      const f = fixture({ releaseMode });
      const res = await f.app.request(path, { method: "POST", headers: { authorization: headers.authorization } }, { ...env, ENVIRONMENT });
      expect(res.status).toBe(403);
      expect(f.resolveDb).not.toHaveBeenCalled();
      expect(f.acquirePrisma).not.toHaveBeenCalled();
    });

  it.each(["canary", "full-ingest"])("keeps %s disabled in production launch mode", async (command) => {
    const f = fixture();
    expect((await f.app.request("/catalog/admin/" + command, { method: "POST", headers }, env)).status).toBe(403);
    expect(f.acquirePrisma).not.toHaveBeenCalled();
  });

});

describe("launch-slot dependencies", () => {
  it.each([undefined, "malformed", { get: () => Promise.reject(new Error("private")) }])(
    "checks the signing key before DB resolution %j", async (key) => {
      const f = fixture();
      const res = await f.post(payload, { ...env, INGEST_SIGNING_KEY: key });
      expect(res.status).toBe(503);
      expect(await res.text()).not.toContain("private");
      expect(f.resolveDb).not.toHaveBeenCalled();
      expect(f.acquirePrisma).not.toHaveBeenCalled();
    });

  it("rejects a malformed store before a claim", async () => {
    const { store } = inMemoryObjectStore();
    Reflect.set(store, "putIfMatch", null);
    const f = fixture({ resolveStore: () => store });
    expect((await f.post()).status).toBe(503);
    expect(f.acquirePrisma).not.toHaveBeenCalled();
  });

  it.each([{ resolveDb: null }, { resolveStore: null }, { resolveStore: () => null }, { resolveDb: () => Promise.resolve(null) },
    { resolveDb: () => Promise.resolve({ connStr: "https://wrong.example" }) }, { resolveDb: () => Promise.resolve({ connStr: "bad" }) },
    { resolveDb: () => Promise.reject(new Error("private")) }])("requires valid storage %j", async (options) => {
    const f = fixture(options);
    const res = await f.post();
    expect(res.status).toBe(503);
    expect(f.acquirePrisma).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  });
});
