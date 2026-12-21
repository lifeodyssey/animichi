/**
 * `ItineraryDraftList` stories — zero-mock: the immutable session view is a
 * fixture and every command is a `fn()` spy. The 6-second undo, the swap
 * chips, and the save CTA are exercised as observable behavior in play
 * tests; actionable copy follows the toolbar locale.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { ItineraryDraftList, type ItineraryDraftListProps } from "./ItineraryDraftList";
import { UNDO_WINDOW_MS } from "./lib/constants";
import { draftListLabels, stageLocaleOf } from "./stories-copy";
import { AGATA_SHRINE, KEIHAN_UJI_STATION, sessionViewOf } from "./stories-fixtures";

const meta = {
  title: "Washi/Stage/ItineraryDraftList",
  component: ItineraryDraftList,
} satisfies Meta<typeof ItineraryDraftList>;

export default meta;
type Story = StoryObj<typeof meta>;

function localizedProps(args: ItineraryDraftListProps, globals: unknown): ItineraryDraftListProps {
  return { ...args, labels: draftListLabels(stageLocaleOf(globals)) };
}

function renderList(args: ItineraryDraftListProps, context: { globals: unknown }) {
  return <ItineraryDraftList {...localizedProps(args, context.globals)} />;
}

function baseArgs(): Partial<ItineraryDraftListProps> {
  return { view: sessionViewOf(), onCommand: fn(), labels: draftListLabels("ja") };
}

export const Rest: Story = {
  args: baseArgs() as ItineraryDraftListProps,
  render: renderList,
  play: async ({ canvasElement }) => {
    const rows = within(canvasElement).getAllByRole("listitem");
    await expect(rows.length).toBe(4);
  },
};

export const SwapEmitsCommand: Story = {
  args: baseArgs() as ItineraryDraftListProps,
  render: renderList,
  play: async ({ canvasElement, args }) => {
    const chips = within(canvasElement).getAllByRole("group");
    await expect(chips.length).toBeGreaterThan(0);
    await userEvent.click(within(canvasElement).getByRole("button", { name: new RegExp(AGATA_SHRINE.name, "u") }));
    await expect(args.onCommand).toHaveBeenCalledWith({ type: "swap_anchor", groupId: "group-uji-shrines", replacementPointId: AGATA_SHRINE.id });
  },
};

export const UndoWindow: Story = {
  args: { ...baseArgs(), view: sessionViewOf({ undoAvailableUntil: UNDO_WINDOW_MS }), nowMs: 0 } as ItineraryDraftListProps,
  render: renderList,
  play: async ({ canvasElement, args, globals }) => {
    const labels = draftListLabels(stageLocaleOf(globals));
    await userEvent.click(within(canvasElement).getByRole("button", { name: labels.undoLabel }));
    await expect(args.onCommand).toHaveBeenCalledWith({ type: "undo" });
  },
};

export const SaveEmitsCommand: Story = {
  args: baseArgs() as ItineraryDraftListProps,
  render: renderList,
  play: async ({ canvasElement, args, globals }) => {
    const labels = draftListLabels(stageLocaleOf(globals));
    await userEvent.click(within(canvasElement).getByRole("button", { name: labels.saveLabel }));
    await expect(args.onCommand).toHaveBeenCalledWith({ type: "save_route", title: labels.saveTitle });
  },
};

export const ErrorDismiss: Story = {
  args: { ...baseArgs(), view: sessionViewOf({ error: "planning_failed" }) } as ItineraryDraftListProps,
  render: renderList,
  play: async ({ canvasElement, args, globals }) => {
    const labels = draftListLabels(stageLocaleOf(globals));
    await expect(within(canvasElement).getByRole("alert")).toBeVisible();
    await userEvent.click(within(canvasElement).getByRole("button", { name: labels.dismissLabel }));
    await expect(args.onCommand).toHaveBeenCalledWith({ type: "dismiss_error" });
  },
};

export const BusyRecognizing: Story = {
  args: { ...baseArgs(), view: sessionViewOf({ stage: "recognizing", clusters: [] }) } as ItineraryDraftListProps,
  render: renderList,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("status")).toBeVisible();
  },
};

export const Empty: Story = {
  args: { ...baseArgs(), view: sessionViewOf({ clusters: [] }) } as ItineraryDraftListProps,
  render: renderList,
  play: async ({ canvasElement, globals }) => {
    const labels = draftListLabels(stageLocaleOf(globals));
    await expect(within(canvasElement).getByText(labels.emptyTitle)).toBeVisible();
    await expect(within(canvasElement).getByRole("button", { name: labels.saveLabel })).toBeDisabled();
  },
};

export const Disabled: Story = {
  args: { ...baseArgs(), disabled: true } as ItineraryDraftListProps,
  render: renderList,
  play: async ({ canvasElement, globals }) => {
    const labels = draftListLabels(stageLocaleOf(globals));
    await expect(within(canvasElement).getByRole("button", { name: labels.saveLabel })).toBeDisabled();
  },
};

export const SelectedStop: Story = {
  args: { ...baseArgs(), selectedPointId: KEIHAN_UJI_STATION.id, onSelectPoint: fn() } as ItineraryDraftListProps,
  render: renderList,
  play: async ({ canvasElement, args }) => {
    const headline = within(canvasElement).getByRole("button", { pressed: true });
    await expect(headline).toBeVisible();
    await userEvent.click(headline);
    await expect(args.onSelectPoint).toHaveBeenCalledWith(KEIHAN_UJI_STATION.id);
  },
};

export const Focus: Story = {
  args: baseArgs() as ItineraryDraftListProps,
  render: (args, context) => <div className="ui-force-focus rounded-2xl">{renderList(args, context)}</div>,
};
