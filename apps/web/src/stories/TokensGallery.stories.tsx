/**
 * Runtime Tokens Gallery — the living document of `src/styles/v4-tokens.css`
 * (FE-T1). Zero mocks: every swatch consumes the semantic utilities the
 * token layer registers, so flipping the palette/appearance toolbar above
 * repaints the whole gallery in the same frame — exactly the token contract.
 * No hex/rgb/oklch literal appears in this file; where the token layer
 * exposes no utility (motion durations), the story reads the custom property
 * off the computed style at runtime.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import type { CSSProperties, ReactNode } from "react";
import { cn } from "../lib/utils";
import "../components/ui/ui.css";

const meta = {
  title: "Washi/Tokens Gallery",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

type SwatchDef = Readonly<{ label: string; swatchClass: string; note?: string }>;

function Section({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-prose font-semibold text-ink">{title}</h2>
      {children}
    </section>
  );
}

function Swatch({ label, swatchClass, note }: SwatchDef) {
  return (
    <figure className="flex flex-col gap-1">
      <span className={cn("flex h-16 w-full items-end rounded-xl border border-hairline p-2", swatchClass)}>
        <span className="text-caption">{label}</span>
      </span>
      {note === undefined ? null : <figcaption className="text-caption text-ink-secondary">{note}</figcaption>}
    </figure>
  );
}

function SwatchGrid({ swatches }: Readonly<{ swatches: readonly SwatchDef[] }>) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {swatches.map((swatch) => <Swatch key={swatch.label} {...swatch} />)}
    </div>
  );
}

const SURFACE_SWATCHES: readonly SwatchDef[] = [
  { label: "bg-washi", swatchClass: "bg-washi text-ink", note: "page paper floor" },
  { label: "bg-surface", swatchClass: "bg-surface text-ink", note: "raised white surface" },
  { label: "bg-surface-subtle", swatchClass: "bg-surface-subtle text-ink", note: "recessed ground" },
  { label: "text-ink", swatchClass: "bg-washi text-ink", note: "primary ink" },
  { label: "text-ink-secondary", swatchClass: "bg-washi text-ink-secondary", note: "secondary ink" },
  { label: "border-hairline", swatchClass: "bg-surface text-ink border-4 border-hairline", note: "1px hairline, 8% ink" },
  { label: "border-separator", swatchClass: "bg-surface text-ink border-4 border-separator", note: "separator, 16% ink" },
];

const INARI_SWATCHES: readonly SwatchDef[] = [
  { label: "bg-inari", swatchClass: "bg-inari text-on-inari", note: "稲荷朱紅 accent" },
  { label: "bg-inari-pressed", swatchClass: "bg-inari-pressed text-on-inari", note: "pressed state" },
  { label: "text-on-inari", swatchClass: "bg-inari text-on-inari", note: "ink on the accent" },
  { label: "bg-inari-soft", swatchClass: "bg-inari-soft text-ink", note: "soft tint ground" },
  { label: "bg-hanko", swatchClass: "bg-hanko text-on-inari", note: "巡礼済 stamp red" },
];

const FOX_SWATCHES: readonly SwatchDef[] = [
  { label: "bg-fox", swatchClass: "bg-fox text-ink", note: "the fox" },
  { label: "text-fox-ink", swatchClass: "bg-fox-soft text-fox-ink", note: "fox ink pair" },
  { label: "bg-fox-soft", swatchClass: "bg-fox-soft text-fox-ink", note: "fox soft ground" },
];

const STATUS_SWATCHES: readonly SwatchDef[] = [
  { label: "bg-positive", swatchClass: "bg-positive text-on-inari", note: "success" },
  { label: "text-warning-ink", swatchClass: "bg-fox-soft text-warning-ink", note: "warning ink" },
  { label: "bg-negative", swatchClass: "bg-negative text-on-inari", note: "error" },
  { label: "bg-info", swatchClass: "bg-info text-on-inari", note: "information" },
];

const BANGUMI_HUES: readonly number[] = [28, 250, 158, 330];

function BangumiSwatch({ hue }: Readonly<{ hue: number }>) {
  return (
    <figure className="flex flex-col gap-1">
      <span style={{ "--bangumi-hue": hue } as CSSProperties} className="bg-bangumi flex h-16 w-full items-end rounded-xl p-2 text-on-inari">
        <span className="text-caption tabular-nums">hue {hue}</span>
      </span>
      <figcaption className="text-caption text-ink-secondary">.bg-bangumi · --bangumi-hue {hue}</figcaption>
    </figure>
  );
}

function BangumiRow() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {BANGUMI_HUES.map((hue) => <BangumiSwatch key={hue} hue={hue} />)}
    </div>
  );
}

function TypeScale() {
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-hairline bg-surface p-4">
      <p className="prose-measure text-prose text-ink">text-prose — 宇治の聖地を一日で巡る旅。等々力の踏切で、久美子と麗奈が音を重ねた。</p>
      <p className="text-body text-ink">text-body — 1rem body copy, the default reading size across the workbench.</p>
      <p className="text-caption text-ink-secondary">text-caption — 0.8125rem helper text, metadata, badges and chips.</p>
      <p className="text-body tabular-nums text-ink">tabular-nums — 12:34 · ¥1,280 · 06:15 発</p>
    </div>
  );
}

/* `.ui-force-focus` pins the exact `--v4-shadow-focus-ring` double ring on
 * the static canvas — a real `:focus-visible` state cannot survive a
 * screenshot, so the gallery documents the ring with the same shadow the
 * keyboard interaction produces, zero hardcoded colours. */
function FocusRingDemo() {
  return (
    <div className="flex flex-wrap items-center gap-4">
      <button type="button" className="v4-focus-ring ui-force-focus ui-tap rounded-full bg-inari px-5 text-body font-medium text-on-inari">
        .v4-focus-ring — pinned here, live on Tab
      </button>
      <span className="text-caption text-ink-secondary">double ring: 2px ground + 4px ink, legible on every surface</span>
    </div>
  );
}

function readMotionToken(name: string): string {
  if (typeof window === "undefined") return "—";
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "—";
}

function MotionSwatch({ name, note }: Readonly<{ name: string; note: string }>) {
  return (
    <figure className="flex flex-col gap-1 rounded-xl border border-hairline bg-surface p-3">
      <span className="text-body font-medium text-ink">{name}</span>
      <span className="text-caption tabular-nums text-ink-secondary">{readMotionToken(name)}</span>
      <figcaption className="text-caption text-ink-secondary">{note}</figcaption>
    </figure>
  );
}

function MotionRow() {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <MotionSwatch name="--v4-motion-enter" note="entering surfaces: slower, deliberate" />
      <MotionSwatch name="--v4-motion-exit" note="exiting: faster, out of the way" />
      <MotionSwatch name="--v4-motion-instant" note="motion that must read as none" />
    </div>
  );
}

function ColorSections() {
  return (
    <>
      <Section title="Surfaces & inks"><SwatchGrid swatches={SURFACE_SWATCHES} /></Section>
      <Section title="Inari accent family · 稲荷朱紅"><SwatchGrid swatches={INARI_SWATCHES} /></Section>
      <Section title="Fox companion family"><SwatchGrid swatches={FOX_SWATCHES} /></Section>
      <Section title="Semantic status family"><SwatchGrid swatches={STATUS_SWATCHES} /></Section>
    </>
  );
}

function ReadingSections() {
  return (
    <>
      <Section title="Per-Bangumi dynamic hue"><BangumiRow /></Section>
      <Section title="3-step rem type scale"><TypeScale /></Section>
      <Section title="Double-ring focus"><FocusRingDemo /></Section>
      <Section title="Asymmetric motion"><MotionRow /></Section>
    </>
  );
}

function Gallery() {
  return (
    <div className="flex flex-col gap-10 bg-washi p-4 text-ink sm:p-8" data-testid="tokens-gallery">
      <ColorSections /><ReadingSections />
    </div>
  );
}

export const AllTokens: Story = {
  render: () => <Gallery />,
  play: async ({ canvasElement }) => {
    const gallery = canvasElement.querySelector('[data-testid="tokens-gallery"]');
    await expect(gallery).not.toBeNull();
    await expect(canvasElement.querySelectorAll("section").length).toBe(8);
    await expect(gallery?.scrollWidth ?? 0).toBeLessThanOrEqual((gallery?.clientWidth ?? 0) + 1);
  },
};
