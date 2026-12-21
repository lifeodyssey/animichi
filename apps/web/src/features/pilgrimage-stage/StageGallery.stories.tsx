/**
 * Stage Gallery — the three Tier-1 pilgrimage-stage surfaces across all 8
 * interaction states (rest / hover / active / focus / disabled / loading /
 * error / empty) in one responsive canvas, zero mocks. Hover and active are
 * pinned through the same `*-pressed` utility the real interaction applies
 * (flat washi shares that step, per the primitives gallery); focus rides the
 * `.ui-force-focus` gallery helper; loading/error/empty come from the
 * surfaces' own props. This is the canvas the pixel baselines are taken on.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, within } from "storybook/test";
import type { ReactNode } from "react";
import { ItineraryDraftList } from "./ItineraryDraftList";
import { PointMapCanvas } from "./PointMapCanvas";
import { PointPostcardCompare } from "./PointPostcardCompare";
import { compareLabels, draftListLabels, mapCanvasLabels, stageLocaleOf } from "./stories-copy";
import { UJI_BRIDGE, flatPhotoDataUri, sessionViewOf, ujiClusters } from "./stories-fixtures";

const meta = {
  title: "Washi/Stage/Gallery",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** The gallery's in-memory map double: a real port implementation painting the accent-soft ground. */
function galleryMapSurface() {
  const noop = () => undefined;
  const mount = (container: HTMLElement) => {
    container.style.backgroundColor = "var(--v4-accent-soft)";
    return Promise.resolve();
  };
  return { mount, unmount: noop, status: () => "ready" as const, syncPoints: noop, focus: noop, fitBounds: noop };
}

const ANIME_FRAME = flatPhotoDataUri("#c8553d", "アニメ");
const FIELD_PHOTO = flatPhotoDataUri("#3d6b57", "現地");

function StateSection({ state, children }: Readonly<{ state: string; children: ReactNode }>) {
  return (
    <section data-state={state} className="flex flex-col gap-3">
      <h2 className="text-caption font-semibold uppercase tracking-wide text-ink-secondary">{state}</h2>
      <div className="grid gap-4 lg:grid-cols-3 [&>*]:min-w-0">{children}</div>
    </section>
  );
}

function mapOf(locale: ReturnType<typeof stageLocaleOf>, stateSuffix?: string, overrides?: Partial<Parameters<typeof PointMapCanvas>[0]>) {
  const base = mapCanvasLabels(locale);
  const labels = stateSuffix === undefined ? base : { ...base, listLabel: `${base.listLabel} · ${stateSuffix}` };
  return <PointMapCanvas clusters={ujiClusters()} onSelectPoint={fn()} labels={labels} className="min-h-64" {...overrides} />;
}

function listOf(locale: ReturnType<typeof stageLocaleOf>, stateSuffix?: string, overrides?: Partial<Parameters<typeof ItineraryDraftList>[0]>) {
  const base = draftListLabels(locale);
  const labels = stateSuffix === undefined ? base : { ...base, draftListLabel: `${base.draftListLabel} · ${stateSuffix}` };
  return <ItineraryDraftList view={sessionViewOf()} onCommand={fn()} labels={labels} {...overrides} />;
}

function compareOf(locale: ReturnType<typeof stageLocaleOf>, stateSuffix?: string, overrides?: Partial<Parameters<typeof PointPostcardCompare>[0]>) {
  const base = compareLabels(locale);
  const labels = stateSuffix === undefined ? base : { ...base, postcardLabel: `${base.postcardLabel ?? "postcard"} · ${stateSuffix}` };
  return <PointPostcardCompare point={UJI_BRIDGE} animeFrameUrl={ANIME_FRAME} fieldPhotoUrl={FIELD_PHOTO} onCheckIn={fn()} onShare={fn()} labels={labels} {...overrides} />;
}

function busyView() {
  return sessionViewOf({ stage: "curating", clusters: [] });
}

function emptyView() {
  return sessionViewOf({ clusters: [] });
}

function RestRow({ locale }: Readonly<{ locale: ReturnType<typeof stageLocaleOf> }>) {
  return <>{mapOf(locale, "rest")}{listOf(locale, "rest")}{compareOf(locale, "rest")}</>;
}

function HoverRow({ locale }: Readonly<{ locale: ReturnType<typeof stageLocaleOf> }>) {
  return <>{mapOf(locale, "hover")}{listOf(locale, "hover")}{compareOf(locale, "hover")}</>;
}

function ActiveRow({ locale }: Readonly<{ locale: ReturnType<typeof stageLocaleOf> }>) {
  return <>{mapOf(locale, "active")}{listOf(locale, "active")}{compareOf(locale, "active")}</>;
}

function FocusRow({ locale }: Readonly<{ locale: ReturnType<typeof stageLocaleOf> }>) {
  return (
    <>
      <div className="ui-force-focus rounded-2xl">{mapOf(locale, "focus", { selectedPointId: UJI_BRIDGE.id })}</div>
      <div className="ui-force-focus rounded-2xl">{listOf(locale, "focus")}</div>
      <div className="ui-force-focus rounded-2xl">{compareOf(locale, "focus")}</div>
    </>
  );
}

function DisabledRow({ locale }: Readonly<{ locale: ReturnType<typeof stageLocaleOf> }>) {
  return <>{mapOf(locale, "disabled", { onSelectPoint: undefined })}{listOf(locale, "disabled", { disabled: true })}{compareOf(locale, "disabled", { disabled: true })}</>;
}

function LoadingRow({ locale }: Readonly<{ locale: ReturnType<typeof stageLocaleOf> }>) {
  return <>{mapOf(locale, "loading", { clusters: [], loading: true })}{listOf(locale, "loading", { view: busyView() })}{compareOf(locale, "loading", { loading: true })}</>;
}

function ErrorRow({ locale }: Readonly<{ locale: ReturnType<typeof stageLocaleOf> }>) {
  return <>{mapOf(locale, "error", { clusters: [], error: "upstream_unavailable", onRetry: fn() })}{listOf(locale, "error", { view: sessionViewOf({ error: "planning_failed" }) })}{compareOf(locale, "error", { error: "upstream_unavailable", onRetry: fn() })}</>;
}

function EmptyRow({ locale }: Readonly<{ locale: ReturnType<typeof stageLocaleOf> }>) {
  return <>{mapOf(locale, "empty", { clusters: [] })}{listOf(locale, "empty", { view: emptyView() })}{compareOf(locale, "empty", { animeFrameUrl: "", fieldPhotoUrl: undefined })}</>;
}

type GalleryRow = (props: Readonly<{ locale: ReturnType<typeof stageLocaleOf> }>) => ReactNode;

const ROWS: readonly (readonly [state: string, Row: GalleryRow])[] = [
  ["rest", RestRow],
  ["hover", HoverRow],
  ["active", ActiveRow],
  ["focus", FocusRow],
  ["disabled", DisabledRow],
  ["loading", LoadingRow],
  ["error", ErrorRow],
  ["empty", EmptyRow],
];

function GalleryCanvas({ locale }: Readonly<{ locale: ReturnType<typeof stageLocaleOf> }>) {
  return (
    <div className="flex flex-col gap-8 bg-washi p-4">
      {ROWS.map(([state, Row]) => <StateSection key={state} state={state}><Row locale={locale} /></StateSection>)}
    </div>
  );
}

export const EightStateShowcase: Story = {
  render: (_args, context) => <GalleryCanvas locale={stageLocaleOf(context.globals)} />,
  play: async ({ canvasElement }) => {
    const sections = canvasElement.querySelectorAll("[data-state]");
    await expect(sections.length).toBe(8);
    await expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth + 1);
  },
};

export const WideToriiBaseline: Story = {
  render: (_args, context) => (
    <div className="grid gap-4 bg-washi p-4 lg:grid-cols-2 [&>*]:min-w-0">
      {mapOf(stageLocaleOf(context.globals), undefined, { className: "min-h-96", mapSurface: galleryMapSurface() })}
      {listOf(stageLocaleOf(context.globals), "baseline")}
      {compareOf(stageLocaleOf(context.globals), "baseline", { className: "lg:col-span-2 mx-auto w-full max-w-md" })}
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getAllByRole("slider").length).toBe(1);
  },
};
