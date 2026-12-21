/**
 * `BangumiDetailView` stories — 0-mock. The virtualized long-list story feeds
 * 120 fixture rows so the windowing path is what the workshop renders, and
 * the selection story drives the same toggle callbacks the wrapper owns.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import { BangumiDetailView } from "./BangumiDetailView";
import { directoryCopyFor } from "./copy";
import type { DirectoryPointRow } from "./lib/types";

const meta = {
  title: "Washi/Directory/BangumiDetail",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function fixtureRow(index: number): DirectoryPointRow {
  const city = index % 3 === 0 ? "Hida" : undefined;
  return { pointId: `pt-${String(index)}`, name: `須賀神社 ${String(index + 1)}番`, episode: (index % 12) + 1, timeSeconds: 60 + index * 37, city, latitude: 35.68, longitude: 139.71 };
}

function fixtureRows(count: number): DirectoryPointRow[] {
  return Array.from({ length: count }, (_, index) => fixtureRow(index));
}

function detailProps(globals: unknown, rows: DirectoryPointRow[], selected: readonly string[] = []) {
  const noop = () => undefined;
  const selection = { selectedPointIds: selected, onSelectionChange: noop, onStartItinerary: noop };
  return { bangumiId: "1001", hueDegrees: 352, rows, ...selection, copy: directoryCopyFor(storyLocaleOf(globals)), dataState: "ready" as const };
}

export const VirtualizedLongList: Story = {
  render: (_args, context) => <BangumiDetailView {...detailProps(context.globals, fixtureRows(120))} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const rendered = canvasElement.querySelectorAll('[role="listitem"]').length;
    await expect(rendered).toBeLessThan(120);
    await expect(rendered).toBeGreaterThan(0);
    await expect(canvas.getByText("須賀神社 1番")).toBeVisible();
  },
};

export const WithSelection: Story = {
  render: (_args, context) => <BangumiDetailView {...detailProps(context.globals, fixtureRows(12), ["pt-1", "pt-3"])} />,
  play: async ({ canvasElement }) => {
    const pressed = canvasElement.querySelectorAll('button[aria-pressed="true"]').length;
    await expect(pressed).toBe(2);
  },
};

export const ShortDirectory: Story = {
  render: (_args, context) => <BangumiDetailView {...detailProps(context.globals, fixtureRows(8))} />,
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelectorAll('[role="listitem"]')).toHaveLength(8);
  },
};

export const Loading: Story = {
  render: (_args, context) => <BangumiDetailView {...detailProps(context.globals, [])} dataState="loading" />,
};

export const LoadError: Story = {
  render: (_args, context) => <BangumiDetailView {...detailProps(context.globals, [])} dataState="error" onRetry={() => undefined} />,
};

export const EmptyDirectory: Story = {
  render: (_args, context) => <BangumiDetailView {...detailProps(context.globals, [])} />,
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelectorAll('[role="listitem"]')).toHaveLength(0);
  },
};
