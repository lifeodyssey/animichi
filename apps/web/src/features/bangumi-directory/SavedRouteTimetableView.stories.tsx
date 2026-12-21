/**
 * `SavedRouteTimetableView` stories — 0-mock. The mixed-leg story is the
 * canonical demonstration of the v2 law in the visual layer: a train segment
 * and a walk segment side by side, never one blurred duration.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import { SavedRouteTimetableView } from "./SavedRouteTimetableView";
import { directoryCopyFor } from "./copy";
import type { SavedRouteTimetableData } from "./lib/types";

const meta = {
  title: "Washi/Directory/SavedRouteTimetable",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function fixtureStops(): SavedRouteTimetableData["stops"] {
  return [
    { stopIndex: 0, clusterId: "p1", name: "須賀神社", bangumiTitles: ["君の名は。"], dwellMinutes: 30, inboundLeg: undefined },
    { stopIndex: 1, clusterId: "p2", name: "四ツ谷駅", bangumiTitles: ["君の名は。"], dwellMinutes: 20, inboundLeg: { legIndex: 0, transitMinutes: 18, walkMinutes: 9 } },
    { stopIndex: 2, clusterId: "p3", name: "聖蹟桜ヶ丘駅", bangumiTitles: [], dwellMinutes: 15, inboundLeg: { legIndex: 1, transitMinutes: 34, walkMinutes: 0 } },
  ];
}

function fixtureData(): SavedRouteTimetableData {
  const identity = { routeId: "11111111-1111-4111-8111-111111111111", title: "須賀神社めぐり", bangumiTitles: ["君の名は。"] };
  const totals = { totalTransitMinutes: 52, totalWalkMinutes: 9, totalDwellMinutes: 65 };
  return { ...identity, stops: fixtureStops(), ...totals };
}

function timetableProps(globals: unknown, data = fixtureData()) {
  return {
    data,
    copy: directoryCopyFor(storyLocaleOf(globals)),
    walkHref: "/walk/11111111-1111-4111-8111-111111111111",
    dataState: "ready" as const,
  };
}

export const MixedTransitAndWalk: Story = {
  render: (_args, context) => <SavedRouteTimetableView {...timetableProps(context.globals)} />,
  play: async ({ canvasElement, globals }) => {
    const copy = directoryCopyFor(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    await expect(canvas.getAllByText(copy.transitUnit).length).toBeGreaterThan(0);
    await expect(canvas.getAllByText(copy.walkUnit).length).toBeGreaterThan(0);
    // the v2 law: transit 18 + walk 9 never blurs into 27
    await expect(canvas.queryByText("27")).toBeNull();
    await expect(canvas.getByText("須賀神社").getAttribute("lang")).toBe("ja");
  },
};

export const Loading: Story = {
  render: (_args, context) => <SavedRouteTimetableView {...timetableProps(context.globals)} dataState="loading" />,
};

export const LoadError: Story = {
  render: (_args, context) => <SavedRouteTimetableView {...timetableProps(context.globals)} dataState="error" onRetry={() => undefined} />,
};

export const NoWalkModeHost: Story = {
  name: "Host without walk mode",
  render: (_args, context) => {
    const props = timetableProps(context.globals);
    const { walkHref: _omitted, ...rest } = props;
    return <SavedRouteTimetableView {...rest} />;
  },
  play: async ({ canvasElement, globals }) => {
    const copy = directoryCopyFor(storyLocaleOf(globals));
    await expect(within(canvasElement).queryByText(copy.openWalkLabel)).toBeNull();
  },
};
