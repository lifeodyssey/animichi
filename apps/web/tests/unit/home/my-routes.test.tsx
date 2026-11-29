/**
 * @vitest-environment jsdom
 *
 * SUT: the home "my routes" block — what it shows while the saved-route read is
 * in flight, for each lifecycle stage, when the read fails, and when the caller
 * has no routes yet.
 */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MyRoutes } from "../../../src/features/my-routes/components/MyRoutes";
import { server } from "../../msw/node";
import {
  completedRoute,
  draftRoute,
  savedRoute,
  usersSavedRoutesAllStagesHandler,
  usersSavedRoutesEmptyHandler,
  usersSavedRoutesOutageHandler,
} from "../../msw/users";
import { setLanguages } from "../_i18n";
import { renderHome } from "./_render";

beforeEach(() => { setLanguages(["ja-JP"]); });
afterEach(cleanup);

function cardTitles(): readonly (string | null)[] {
  return screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
}

describe("MyRoutes read states", () => {
  it("announces the read while it is in flight", () => {
    server.use(usersSavedRoutesAllStagesHandler);
    renderHome(<MyRoutes />);
    expect(screen.getByRole("status").textContent).toContain("読み込んでいます");
  });

  it("shows the newest route first with its stage and next step", async () => {
    server.use(usersSavedRoutesAllStagesHandler);
    renderHome(<MyRoutes />);
    expect(await screen.findByText(savedRoute.title)).toBeTruthy();
    expect(cardTitles()).toEqual([savedRoute.title, completedRoute.title, draftRoute.title]);
  });

  it("labels each stage and points its next step at the stage's destination", async () => {
    server.use(usersSavedRoutesAllStagesHandler);
    renderHome(<MyRoutes />);
    expect(await screen.findByRole("link", { name: "編集を続ける" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "編集を続ける" }).getAttribute("href")).toBe(`/chat?route=${draftRoute.id}`);
    expect(screen.getByRole("link", { name: "出発する" }).getAttribute("href")).toBe(`/routes/${savedRoute.id}`);
    expect(screen.getByRole("link", { name: "ふり返る" }).getAttribute("href")).toBe(`/routes/${completedRoute.id}`);
    expect(screen.getByText("出発の準備")).toBeTruthy();
    expect(screen.getByText("歩いた道")).toBeTruthy();
    expect(screen.getByText("草稿")).toBeTruthy();
    expect(screen.getByText(`${String(savedRoute.point_ids.length)} スポット`)).toBeTruthy();
  });

  it("says the routes are not loaded yet and re-reads them when the retry is pressed", async () => {
    let reads = 0;
    server.use(usersSavedRoutesOutageHandler(() => { reads += 1; }));
    renderHome(<MyRoutes />);
    const retry = await screen.findByRole("button", { name: "もう一度試す" });
    expect(screen.getByText("ルートを読み込めませんでした。")).toBeTruthy();
    expect(reads).toBe(1);
    server.use(usersSavedRoutesAllStagesHandler);
    fireEvent.click(retry);
    expect(await screen.findByText(savedRoute.title)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "もう一度試す" })).toBeNull();
  });

  it("invites a first pilgrimage when there is no route yet", async () => {
    server.use(usersSavedRoutesEmptyHandler);
    renderHome(<MyRoutes />);
    expect(await screen.findByText("まだルートがありません。新しい巡礼から始めましょう。")).toBeTruthy();
    expect(screen.queryAllByRole("heading", { level: 3 })).toHaveLength(0);
  });
});

const STAGE_COPY = [
  { tag: "ja-JP", stage: "出発の準備", step: "出発する" },
  { tag: "zh-CN", stage: "准备出发", step: "出发" },
  { tag: "en-US", stage: "Ready to go", step: "Set off" },
] as const;

describe("MyRoutes i18n", () => {
  it.each(STAGE_COPY)("renders the saved stage in $tag", async ({ tag, stage, step }) => {
    setLanguages([tag]);
    server.use(usersSavedRoutesAllStagesHandler);
    renderHome(<MyRoutes />);
    expect(await screen.findByText(stage)).toBeTruthy();
    expect(screen.getByRole("link", { name: step })).toBeTruthy();
  });
});
