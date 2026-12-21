/**
 * `BangumiCatalogView` stories — 0-mock: every story is a fixture object fed
 * straight into the pure-props view. The locale toolbar re-renders each
 * story with the matching `DirectoryCopy`, the same contract the route
 * composition uses.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import { BangumiCatalogView } from "./BangumiCatalogView";
import { directoryCopyFor } from "./copy";
import type { BangumiCatalogEntry } from "./lib/types";

const meta = {
  title: "Washi/Directory/BangumiCatalog",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function fixtureEntries(): BangumiCatalogEntry[] {
  return [
    { bangumiId: "1001", title: "君の名は。", localizedTitle: "你的名字", coverUrl: undefined, city: "Hida", pointsCount: 42, rating: 8.4, hueDegrees: 352 },
    { bangumiId: "1002", title: "響け！ユーフォニアム", localizedTitle: "吹响吧！上低音号", coverUrl: undefined, city: "Uji", pointsCount: 31, rating: 8.9, hueDegrees: 212 },
    { bangumiId: "1003", title: "ヤマノススメ", localizedTitle: "向山进发", coverUrl: undefined, city: "Hanno", pointsCount: 18, rating: undefined, hueDegrees: 130 },
    { bangumiId: "1004", title: "花咲くいろは", localizedTitle: undefined, coverUrl: undefined, city: undefined, pointsCount: 7, rating: 8.1, hueDegrees: 28 },
  ];
}

function catalogProps(globals: unknown, entries: BangumiCatalogEntry[], query = "") {
  return {
    entries,
    copy: directoryCopyFor(storyLocaleOf(globals)),
    query,
    onQueryChange: () => undefined,
    onOpenBangumi: () => undefined,
    dataState: "ready" as const,
  };
}

export const Catalog: Story = {
  render: (_args, context) => <BangumiCatalogView {...catalogProps(context.globals, fixtureEntries())} />,
  play: async ({ canvasElement, globals }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("君の名は。")).toBeVisible();
    await expect(canvas.getByText("君の名は。").getAttribute("lang")).toBe("ja");
    if (storyLocaleOf(globals) === "zh") await expect(canvas.getByText("你的名字")).toBeVisible();
  },
};

export const FilteredNoMatch: Story = {
  render: (_args, context) => <BangumiCatalogView {...catalogProps(context.globals, fixtureEntries(), "zz-no-such-work")} />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByText("君の名は。")).toBeNull();
  },
};

export const Loading: Story = {
  render: (_args, context) => <BangumiCatalogView {...catalogProps(context.globals, [])} dataState="loading" />,
};

export const LoadError: Story = {
  render: (_args, context) => <BangumiCatalogView {...catalogProps(context.globals, [])} dataState="error" onRetry={() => undefined} />,
};

export const EmptyCatalog: Story = {
  render: (_args, context) => <BangumiCatalogView {...catalogProps(context.globals, [])} />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("list")).toBeNull();
  },
};
