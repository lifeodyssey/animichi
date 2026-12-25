/**
 * @vitest-environment jsdom
 *
 * SUT: `RecentRoutes` — the 進行中のしおり quick-resume list.
 *
 * Ways it could fail, written first:
 * 1. a guest or a still-pending session fires the saved-routes read (a
 *    guaranteed 401 on every stage page);
 * 2. a signed-in visitor sees more than the launcher's three routes, or a
 *    row that does not resume its own `/routes/{id}`;
 * 3. the stop count drops out of the row.
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RecentRoutes } from "../../../src/components/stage-shell/RecentRoutes";
import { shellCopyRecord } from "../../../src/components/stage-shell/shell-copy";
import { server } from "../../msw/node";
import { SAVED_ROUTE_ID, USER_SAVED_ROUTES_URL, userSavedRoutesHandler } from "../../msw/user-routes";
import { renderHome } from "../home/_render";

const copy = shellCopyRecord("ja");

beforeEach(() => { server.use(userSavedRoutesHandler); });
afterEach(cleanup);

function countHits(): string[] {
  const hits: string[] = [];
  server.use(http.get(USER_SAVED_ROUTES_URL, () => { hits.push("hit"); return HttpResponse.json({ saved_routes: [] }); }));
  return hits;
}

describe("RecentRoutes", () => {
  it.each(["anonymous", "pending"] as const)("never reads saved routes while %s", async (status) => {
    const hits = countHits();
    const { client } = renderHome(<RecentRoutes copy={copy} status={status} />);
    expect(await screen.findByText(copy.inProgressEmpty)).toBeTruthy();
    expect(client.isFetching()).toBe(0);
    expect(hits).toEqual([]);
  });

  it("resumes a signed-in visitor's routes by id, with their stop counts", async () => {
    renderHome(<RecentRoutes copy={copy} status="authenticated" />);
    const row = await screen.findByRole("link", { name: /Suga Shrine loop/u });
    expect(row.getAttribute("href")).toBe(`/routes/${SAVED_ROUTE_ID}`);
    expect(row.textContent).toContain("3 箇所");
    expect(screen.getAllByRole("link").length).toBeLessThanOrEqual(3);
  });

  it("falls back to the hint when the signed-in list is empty", async () => {
    const hits = countHits();
    renderHome(<RecentRoutes copy={copy} status="authenticated" />);
    await waitFor(() => { expect(hits).toEqual(["hit"]); });
    expect(await screen.findByText(copy.inProgressEmpty)).toBeTruthy();
  });
});
