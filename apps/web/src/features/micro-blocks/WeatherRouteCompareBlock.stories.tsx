/**
 * `WeatherRouteCompare` stories — the two-date weather comparison in its
 * rest posture and with long agent-authored copy, proving the hairline
 * divider grid never overflows the narrowest viewport.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import { MicroBlockRenderer } from "./MicroBlockRenderer";
import { microBlockStoryLabels, microCopy } from "./stories-copy";

const meta = {
  title: "Washi/MicroBlocks/WeatherRouteCompare",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const TwoDates: Story = {
  render: (_args, context) => {
    const l = storyLocaleOf(context.globals);
    return <MicroBlockRenderer labels={microBlockStoryLabels(l)} block={{ kind: "WeatherRouteCompare", firstLabel: microCopy("firstDateLabel", l), firstSummary: microCopy("firstWeatherSummary", l), secondLabel: microCopy("secondDateLabel", l), secondSummary: microCopy("secondWeatherSummary", l) }} />;
  },
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    await expect(within(canvasElement).getByText(microCopy("firstWeatherSummary", l))).toBeVisible();
    await expect(within(canvasElement).getByText(microCopy("secondWeatherSummary", l))).toBeVisible();
  },
};

export const LongCopy: Story = {
  name: "Long copy · no overflow",
  render: (_args, context) => {
    const labels = microBlockStoryLabels(storyLocaleOf(context.globals));
    const longSummary = "冬晴れが続きますが、宇治川沿いは北風が強く体感温度はさらに低くなります。平等院の庭園は開いていますが、鳳凰堂の内部拝観は午後早めに締め切られます。";
    return <MicroBlockRenderer labels={labels} block={{ kind: "WeatherRouteCompare", firstLabel: "12月21日（日）— 冬至の前日、たいへん長い日付ラベル", firstSummary: longSummary, secondLabel: "12月22日（月）— こちらも長い日付ラベル", secondSummary: longSummary }} />;
  },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth + 1);
  },
};
