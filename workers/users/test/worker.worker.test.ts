import { IDEMPOTENCY_KEY_HEADER, IDEMPOTENCY_KEY_MAX_LENGTH, SavedRoute, USERS_ERROR_DEFS } from "@animichi/contract";
import { describe, expect, it } from "vitest";
import { createUsersApp } from "../src/index";
import { identityHeaders, TEST_ENV } from "./identity-fixture";
import { fakeUsersPrisma } from "./fake-users-prisma";

function setup() {
  const store = fakeUsersPrisma();
  const app = createUsersApp({ makePrisma: () => store.prisma });
  const headers = identityHeaders("user-a", { "content-type": "application/json" });
  return { app, headers };
}

function save(app: Awaited<ReturnType<typeof setup>>["app"], headers: Record<string, string>, body: unknown) {
  return app.request("/v1/users/saved-routes", {
    method: "POST", headers, body: JSON.stringify(body),
  }, TEST_ENV);
}

describe("Users Worker saved-routes wire", () => {
  it("saves then lists a saved route for the same edge-forwarded identity", async () => {
    const { app, headers } = setup();
    const created = await save(app, headers, { title: "Tokyo", point_ids: ["p1"] });
    expect(created.status).toBe(200);
    const savedRoute: unknown = await created.json();
    expect(SavedRoute.safeParse(savedRoute).success).toBe(true);
    const listed = await app.request("/v1/users/saved-routes", { headers }, TEST_ENV);
    expect(await listed.json()).toMatchObject({ saved_routes: [{ title: "Tokyo" }] });
  });

  it("no longer exposes a session list endpoint and answers a structured 404 (SESSION-1 #959)", async () => {
    const { app, headers } = setup();
    const response = await app.request("/v1/users/sessions?limit=1", { headers }, TEST_ENV);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "not_found", message: "No route matches this request." } });
  });

  it.each([
    [{ point_ids: [] }, "missing title"],
    [{ title: "", point_ids: [] }, "empty title"],
    [{ title: "X", point_ids: Array.from({ length: 501 }, (_, i) => String(i)) }, "501 points"],
    [{ title: "X", point_ids: [], status: "invalid" }, "bad status"],
  ])("returns 400 for %s (%s)", async (body, _label) => {
    const { app, headers } = setup();
    expect((await save(app, headers, body)).status).toBe(400);
  });

});

describe("Users Worker error serialization", () => {
  it("rejects an over-long Idempotency-Key with a typed 400", async () => {
    const { app, headers } = setup();
    const response = await save(
      app, { ...headers, [IDEMPOTENCY_KEY_HEADER]: "k".repeat(IDEMPOTENCY_KEY_MAX_LENGTH + 1) },
      { title: "Tokyo", point_ids: ["p1"] },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      defined: true, code: "IDEMPOTENCY_KEY_INVALID", status: 400,
      message: "The Idempotency-Key is malformed or too long", data: {},
    });
  });

  it("serializes the defined ownership error for a cross-user update", async () => {
    const { app, headers } = setup();
    const created = await save(app, headers, { title: "A", point_ids: [] });
    const savedRoute: unknown = await created.json();
    const parsed = SavedRoute.parse(savedRoute);
    const userB = identityHeaders("user-b", { "content-type": "application/json" });
    const response = await save(app, userB, { id: parsed.id, title: "B", point_ids: [] });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      defined: true, code: "SAVED_ROUTE_NOT_OWNED", status: 403,
      message: "Route belongs to another user", data: { saved_route_id: parsed.id },
    });
  });

});

describe("Users Worker admission and idempotency boundaries", () => {
  it("returns a defined 503 when the database is unconfigured", async () => {
    const { app } = setup();
    const response = await app.request("/v1/users/saved-routes", {
      headers: identityHeaders("user-a"),
    }, { ENVIRONMENT: "test" });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      defined: true, code: "USERS_UNAVAILABLE", status: USERS_ERROR_DEFS.USERS_UNAVAILABLE.status,
      message: USERS_ERROR_DEFS.USERS_UNAVAILABLE.message, data: {},
    });
  });

  it("ignores an over-long Idempotency-Key on a read and on a delete", async () => {
    const { app, headers } = setup();
    const withKey = { ...headers, [IDEMPOTENCY_KEY_HEADER]: "k".repeat(IDEMPOTENCY_KEY_MAX_LENGTH + 1) };
    const created = await save(app, headers, { title: "Tokyo", point_ids: ["p1"] });
    const savedRoute = SavedRoute.parse(await created.json());
    expect((await app.request("/v1/users/saved-routes", { headers: withKey }, TEST_ENV)).status).toBe(200);
    const deleted = await app.request(`/v1/users/saved-routes/${savedRoute.id}`, { method: "DELETE", headers: withKey }, TEST_ENV);
    expect(deleted.status).toBe(200);
  });

  it("does not treat an undeclared POST as the save operation for the Idempotency-Key check", async () => {
    const { app, headers } = setup();
    const withKey = { ...headers, [IDEMPOTENCY_KEY_HEADER]: "k".repeat(IDEMPOTENCY_KEY_MAX_LENGTH + 1) };
    const response = await app.request("/v1/users/saved-routes/not-a-route", { method: "POST", headers: withKey }, TEST_ENV);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "not_found", message: "No route matches this request." } });
  });
});
