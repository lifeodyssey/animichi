import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogRuntime } from "../src/db/prisma";
import type { Env } from "../src/index";
import { catalogRequest } from "./catalog-request";

// SUT: the catalog Worker's `POST /catalog/v2/itinerary` route (`src/index.ts`). Like the
// `/catalog/*` oRPC boundary (`src/request-connection.ts`), it opens the request's Prisma runtime
// only after `handleGuestItineraryV2` validates the body against `GuestItineraryRequestSchema`: an
// invalid body answers 400 with no connection, even while the database is unavailable, and a valid
// body acquires the runtime once.

const database = vi.hoisted(() => ({ acquisitions: 0, fail: true }));

vi.mock("../src/db/prisma", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/db/prisma")>();
  const row = {
    id: "p1", name: "Point p1", name_cn: null, bangumi_id: "b1", episode: null, time_seconds: null,
    image: null, latitude: 35, longitude: 135, origin: null, origin_url: null, city: null,
    title: null, title_cn: null, cover_url: null,
  };
  const runtime = {
    query: () => Promise.resolve([row]),
    [Symbol.asyncDispose]: (): Promise<void> => Promise.resolve(),
  };
  const acquireCatalogRuntime = (): Promise<CatalogRuntime> => {
    database.acquisitions += 1;
    if (database.fail) return Promise.reject(new Error("database unavailable"));
    return Promise.resolve(runtime as unknown as CatalogRuntime);
  };
  return { ...real, acquireCatalogRuntime };
});

// The module graph is warmed here, in the file's import phase: loading it cold inside the first
// case spends that case's time budget (`prisma-connection.worker.test.ts`).
import "../src/db/prisma";

const DATABASE: Env = { DATABASE_URL: "postgresql://fixture@db.test/catalog" };
const HEADERS = { "content-type": "application/json" };

async function itinerary(body: string, env: Env = DATABASE): Promise<{ status: number; acquisitions: number }> {
  const response = await catalogRequest("/catalog/v2/itinerary", { method: "POST", headers: HEADERS, body }, env);
  return { status: response.status, acquisitions: database.acquisitions };
}

beforeEach(() => {
  database.acquisitions = 0;
  database.fail = true;
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("this suite stubs every upstream"))));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /catalog/v2/itinerary validates before acquiring its runtime", () => {
  it("answers malformed JSON with 400 and zero runtime acquisitions", async () => {
    expect(await itinerary("{")).toEqual({ status: 400, acquisitions: 0 });
  });

  it("answers empty pointIds with 400 and zero runtime acquisitions", async () => {
    expect(await itinerary(JSON.stringify({ pointIds: [] }))).toEqual({ status: 400, acquisitions: 0 });
  });

  it("answers an invalid pointIds shape with 400 and zero runtime acquisitions", async () => {
    expect(await itinerary(JSON.stringify({ pointIds: [42] }))).toEqual({ status: 400, acquisitions: 0 });
  });

  it("answers malformed JSON with 400 even when no database is configured", async () => {
    expect(await itinerary("{", {})).toEqual({ status: 400, acquisitions: 0 });
  });

  it("reaches the runtime exactly once for a valid request", async () => {
    database.fail = false;
    const response = await catalogRequest(
      "/catalog/v2/itinerary",
      { method: "POST", headers: HEADERS, body: JSON.stringify({ pointIds: ["p1"] }) },
      DATABASE,
    );
    expect({ status: response.status, acquisitions: database.acquisitions }).toEqual({ status: 200, acquisitions: 1 });
  });
});
