/**
 * Bangumi directory gallery — the three v4 surfaces of FE-T3D on one
 * responsive canvas: the `/anime` catalog, the virtualized Point directory
 * of one work, and the SavedRoute timetable. Zero mocks: fixture objects
 * feed the pure-props views directly, with the locale toolbar driving the
 * same `DirectoryCopy` the route composition uses.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import type { ReactNode } from "react";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import { BangumiCatalogView } from "./BangumiCatalogView";
import { BangumiDetailView } from "./BangumiDetailView";
import { SavedRouteTimetableView } from "./SavedRouteTimetableView";
import { directoryCopyFor } from "./copy";
import type { BangumiCatalogEntry, DirectoryPointRow, SavedRouteTimetableData } from "./lib/types";

const meta = {
  title: "Washi/BangumiDirectory Gallery",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function GallerySection({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-caption font-semibold uppercase tracking-wide text-ink-secondary">{title}</h2>
      {children}
    </section>
  );
}

function galleryEntries(): BangumiCatalogEntry[] {
  return [
    { bangumiId: "1001", title: "君の名は。", localizedTitle: "你的名字", coverUrl: undefined, city: "Hida", pointsCount: 42, rating: 8.4, hueDegrees: 352 },
    { bangumiId: "1002", title: "響け！ユーフォニアム", localizedTitle: "吹响吧！上低音号", coverUrl: undefined, city: "Uji", pointsCount: 31, rating: 8.9, hueDegrees: 212 },
    { bangumiId: "1003", title: "ヤマノススメ", localizedTitle: "向山进发", coverUrl: undefined, city: "Hanno", pointsCount: 18, rating: undefined, hueDegrees: 130 },
  ];
}

function galleryRow(index: number): DirectoryPointRow {
  const city = index % 3 === 0 ? "Hida" : undefined;
  return { pointId: `pt-${String(index)}`, name: `須賀神社 ${String(index + 1)}番`, episode: (index % 12) + 1, timeSeconds: 60 + index * 37, city, latitude: 35.68, longitude: 139.71 };
}

function galleryRows(): DirectoryPointRow[] {
  return Array.from({ length: 40 }, (_, index) => galleryRow(index));
}

function galleryStops(): SavedRouteTimetableData["stops"] {
  return [
    { stopIndex: 0, clusterId: "p1", name: "須賀神社", bangumiTitles: ["君の名は。"], dwellMinutes: 30, inboundLeg: undefined },
    { stopIndex: 1, clusterId: "p2", name: "四ツ谷駅", bangumiTitles: ["君の名は。"], dwellMinutes: 20, inboundLeg: { legIndex: 0, transitMinutes: 18, walkMinutes: 9 } },
  ];
}

function galleryTimetable(): SavedRouteTimetableData {
  const identity = { routeId: "11111111-1111-4111-8111-111111111111", title: "須賀神社めぐり", status: "saved", bangumiTitles: ["君の名は。"] };
  const totals = { totalTransitMinutes: 18, totalWalkMinutes: 9, totalDwellMinutes: 50 };
  return { ...identity, stops: galleryStops(), ...totals };
}

function GalleryCatalog({ copy }: Readonly<{ copy: ReturnType<typeof directoryCopyFor> }>) {
  const noop = () => undefined;
  return <BangumiCatalogView entries={galleryEntries()} copy={copy} query="" onQueryChange={noop} onOpenBangumi={noop} dataState="ready" />;
}

function GalleryDetail({ copy }: Readonly<{ copy: ReturnType<typeof directoryCopyFor> }>) {
  const noop = () => undefined;
  return <BangumiDetailView bangumiId="1001" hueDegrees={352} rows={galleryRows()} selectedPointIds={["pt-2"]} onSelectionChange={noop} onStartItinerary={noop} copy={copy} dataState="ready" />;
}

function GalleryTimetable({ copy }: Readonly<{ copy: ReturnType<typeof directoryCopyFor> }>) {
  return <SavedRouteTimetableView data={galleryTimetable()} copy={copy} onOpenWalk={() => undefined} dataState="ready" />;
}

function GallerySurfaces({ copy }: Readonly<{ copy: ReturnType<typeof directoryCopyFor> }>) {
  return (
    <div className="flex flex-col gap-10 p-6">
      <GallerySection title="/anime — catalog"><GalleryCatalog copy={copy} /></GallerySection>
      <GallerySection title="/anime/$bangumiId — point directory"><GalleryDetail copy={copy} /></GallerySection>
      <GallerySection title="/routes/$routeId — timetable"><GalleryTimetable copy={copy} /></GallerySection>
    </div>
  );
}

export const AllSurfaces: Story = {
  render: (_args, context) => <GallerySurfaces copy={directoryCopyFor(storyLocaleOf(context.globals))} />,
  play: async ({ canvasElement, globals }) => {
    const copy = directoryCopyFor(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    await expect(canvas.getAllByText("君の名は。").length).toBeGreaterThan(0);
    await expect(canvas.getAllByText(copy.transitUnit).length).toBeGreaterThan(0);
    const renderedRows = canvasElement.querySelectorAll('[role="listitem"]').length;
    await expect(renderedRows).toBeLessThan(40);
    await expect(renderedRows).toBeGreaterThan(0);
  },
};
