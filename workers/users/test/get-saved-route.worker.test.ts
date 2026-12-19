import type { GetSavedRouteInput } from "@animichi/contract";
import { ORPCError } from "@orpc/server";
import { describe, expect, it } from "vitest";
import { NeonSavedRouteRepo } from "../src/adapters/neon-saved-route-repo";
import { getSavedRoute, type SingleSavedRouteReader } from "../src/application/get-saved-route";
import type { UsersPrisma } from "../src/db/prisma";
import { fakeUsersPrisma, type FakeSavedRouteRow } from "./fake-users-prisma";

const ID = "00000000-0000-4000-8000-000000000009";
const UNKNOWN = "00000000-0000-4000-8000-000000000008";

function repo(prisma: UsersPrisma): SingleSavedRouteReader {
  return new NeonSavedRouteRepo(prisma);
}

function row(overrides: Partial<FakeSavedRouteRow> = {}): FakeSavedRouteRow {
  return {
    id: ID, user_id: "user-a", title: "Tokyo", point_ids: ["p1"],
    status: "saved", saved_at: null, updated_at: "2026-07-13T04:00:00.000Z", ...overrides,
  };
}

async function errorFor(
  input: GetSavedRouteInput,
  store: ReturnType<typeof fakeUsersPrisma>,
): Promise<ORPCError<string, unknown>> {
  try {
    await getSavedRoute(repo(store.prisma), "user-a", input);
  } catch (error) {
    expect(error).toBeInstanceOf(ORPCError);
    return error as ORPCError<string, unknown>;
  }
  throw new Error("expected getSavedRoute to reject");
}

describe("GetSavedRoute reads one owned route", () => {
  it("returns the normalized owned route in a single query", async () => {
    const store = fakeUsersPrisma([row()]);
    const found = await getSavedRoute(repo(store.prisma), "user-a", { id: ID });
    expect(found).toEqual({
      id: ID, title: "Tokyo", point_ids: ["p1"], status: "saved",
      saved_at: null, updated_at: "2026-07-13T04:00:00.000Z",
    });
    expect(store.queries).toHaveLength(1);
  });

  it("returns SAVED_ROUTE_NOT_FOUND for an unknown id", async () => {
    const error = await errorFor({ id: UNKNOWN }, fakeUsersPrisma());
    expect(error).toMatchObject({ code: "SAVED_ROUTE_NOT_FOUND", status: 404, defined: true });
  });

  it("returns SAVED_ROUTE_NOT_OWNED for another user's route", async () => {
    const store = fakeUsersPrisma([row({ user_id: "user-b" })]);
    const error = await errorFor({ id: ID }, store);
    expect(error).toMatchObject({ code: "SAVED_ROUTE_NOT_OWNED", status: 403, defined: true });
  });
});
