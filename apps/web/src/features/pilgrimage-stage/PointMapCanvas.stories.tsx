/**
 * `PointMapCanvas` stories — zero-mock: the map seam is exercised through a
 * plain in-file `MapSurfacePort` double (it records its calls in the story
 * and paints a flat washi wash so the canvas reads as a surface), never a
 * network tile, never MapLibre. Actionable copy follows the toolbar locale;
 * place names stay Japanese under `lang="ja"`.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import type { MapSurfacePort } from "../../platform/ports";
import { PointMapCanvas, type PointMapCanvasProps } from "./PointMapCanvas";
import { mapCanvasLabels, stageLocaleOf } from "./stories-copy";
import { BYODOIN, UJI_BRIDGE, clusterOfUjiBridge, ujiClusters } from "./stories-fixtures";

const meta = {
  title: "Washi/Stage/PointMapCanvas",
  component: PointMapCanvas,
} satisfies Meta<typeof PointMapCanvas>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The story's in-memory map surface double: a real implementation of the port contract. */
function mountStorySurface(container: HTMLElement): Promise<void> {
  container.dataset.mapMounted = "true";
  container.style.backgroundColor = "var(--v4-accent-soft)";
  return Promise.resolve();
}

function storyMapSurface(): MapSurfacePort {
  const noop = () => undefined;
  return { mount: mountStorySurface, unmount: noop, status: () => "ready", syncPoints: noop, focus: noop, fitBounds: noop };
}

function localizedProps(args: PointMapCanvasProps, globals: unknown): PointMapCanvasProps {
  return { ...args, labels: mapCanvasLabels(stageLocaleOf(globals)) };
}

function renderCanvas(args: PointMapCanvasProps, context: { globals: unknown }) {
  return <PointMapCanvas {...localizedProps(args, context.globals)} />;
}

export const Rest: Story = {
  args: { clusters: ujiClusters(), onSelectPoint: fn(), labels: mapCanvasLabels("ja") },
  render: renderCanvas,
  play: async ({ canvasElement }) => {
    const list = within(canvasElement).getByRole("navigation");
    await expect(list).toBeVisible();
    await expect(within(list).getAllByRole("button").length).toBeGreaterThan(2);
  },
};

export const WithMountedSurface: Story = {
  args: { clusters: ujiClusters(), mapSurface: storyMapSurface(), firstSymbolId: "first-symbol", onSelectPoint: fn(), labels: mapCanvasLabels("ja") },
  render: renderCanvas,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement).getByRole("img");
    await expect(canvas).toBeVisible();
  },
};

export const SelectedPoint: Story = {
  args: { clusters: ujiClusters(), selectedPointId: UJI_BRIDGE.id, onSelectPoint: fn(), labels: mapCanvasLabels("ja") },
  render: renderCanvas,
  play: async ({ canvasElement, globals }) => {
    const list = within(canvasElement).getByRole("navigation", { name: mapCanvasLabels(stageLocaleOf(globals)).listLabel });
    const selected = within(list).getByRole("button", { current: "location" });
    await expect(selected).toHaveAttribute("aria-pressed", "true");
  },
};

export const SelectEmitsCallback: Story = {
  args: { clusters: ujiClusters(), onSelectPoint: fn(), labels: mapCanvasLabels("ja") },
  render: renderCanvas,
  play: async ({ canvasElement, args }) => {
    const target = within(canvasElement).getByRole("button", { name: new RegExp(BYODOIN.name, "u") });
    await userEvent.click(target);
    await expect(args.onSelectPoint).toHaveBeenCalledWith(BYODOIN.id);
  },
};

export const Focus: Story = {
  args: { clusters: ujiClusters(), selectedPointId: UJI_BRIDGE.id, onSelectPoint: fn(), labels: mapCanvasLabels("ja") },
  render: (args, context) => <div className="ui-force-focus rounded-2xl">{renderCanvas(args, context)}</div>,
};

export const Disabled: Story = {
  args: { clusters: ujiClusters(), labels: mapCanvasLabels("ja") },
  render: renderCanvas,
  play: async ({ canvasElement }) => {
    const list = within(canvasElement).getByRole("navigation");
    for (const button of within(list).getAllByRole("button")) await expect(button).toBeDisabled();
  },
};

export const Loading: Story = {
  args: { clusters: [], loading: true, labels: mapCanvasLabels("ja") },
  render: renderCanvas,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("status")).toBeVisible();
  },
};

export const ErrorState: Story = {
  args: { clusters: [], error: "upstream_unavailable", onRetry: fn(), labels: mapCanvasLabels("ja") },
  render: renderCanvas,
  play: async ({ canvasElement, args }) => {
    const alert = within(canvasElement).getByRole("alert");
    await expect(alert).toBeVisible();
    await userEvent.click(within(alert).getByRole("button"));
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
  },
};

export const ErrorWithListFallback: Story = {
  args: { clusters: ujiClusters(), error: "upstream_unavailable", onRetry: fn(), onSelectPoint: fn(), labels: mapCanvasLabels("ja") },
  render: renderCanvas,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("alert")).toBeVisible();
    await expect(within(canvasElement).getByRole("navigation")).toBeVisible();
  },
};

export const Empty: Story = {
  args: { clusters: [], labels: mapCanvasLabels("ja") },
  render: renderCanvas,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("status")).toBeVisible();
    await expect(within(canvasElement).queryByRole("navigation")).toBeNull();
  },
};

export const ClusterFixture: Story = {
  args: { clusters: [clusterOfUjiBridge()], onSelectPoint: fn(), labels: mapCanvasLabels("ja") },
  render: renderCanvas,
};
