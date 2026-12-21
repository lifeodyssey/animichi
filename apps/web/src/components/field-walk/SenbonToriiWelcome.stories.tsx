/**
 * `Washi/FieldWalk/SenbonToriiWelcome` — zero-mock pinned phases of the
 * over-shoulder 千本鳥居 welcome: `gates` (the tunnel over the shoulder),
 * `converged` (walked through), `done` (the crisp あにみち lockup) and the
 * reduced-motion settled frame. Inline vector only — no network, no storage,
 * no timer in the pinned frames; the live timed mount is the last story.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { WelcomeFrame } from "./lib/welcome-frame";
import { SenbonToriiWelcome, welcomeFrameCopy } from "./SenbonToriiWelcome";
import { walkLocaleOf } from "./lib/walk-copy";

const meta = {
  title: "Washi/FieldWalk/SenbonToriiWelcome",
  component: WelcomeFrame,
  /* Fullscreen like the splash the welcome lives in: padded margins would
   * fake overflow on the fixed-height convergence frame. */
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof WelcomeFrame>;

export default meta;
type Story = StoryObj<typeof meta>;

type PinnedRender = NonNullable<Story["render"]>;

function pinnedRender(phase: "gates" | "converged" | "done"): PinnedRender {
  const render: PinnedRender = (_args, context) => (
    <div style={{ width: "100%", maxWidth: 430, height: "100dvh" }}>
      <WelcomeFrame phase={phase} copy={welcomeFrameCopy(walkLocaleOf(context.globals))} />
    </div>
  );
  return render;
}

function pinFrame(phase: "gates" | "converged" | "done"): Story {
  const play: Story["play"] = async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-welcome-phase]")?.getAttribute("data-welcome-phase")).toBe(phase);
  };
  return { args: { phase, copy: welcomeFrameCopy("ja") }, render: pinnedRender(phase), play };
}

export const Gates: Story = pinFrame("gates");
export const Converged: Story = pinFrame("converged");

export const Done: Story = {
  ...pinFrame("done"),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.textContent).toContain("あにみち");
    await expect(canvasElement.textContent).toContain("あの画面に、行こう。");
    await expect(canvasElement.querySelector("img")).toBeNull();
  },
};

/* The reduced-motion truth: the SAME settled frame the timed component
 * renders under `prefers-reduced-motion: reduce` — animation time exactly
 * zero, proven in the mocked-clock vitest suite. */
export const ReducedMotion: Story = pinFrame("done");

export const TimedLive: Story = {
  args: { phase: "done", copy: welcomeFrameCopy("ja") },
  render: (_args, context) => (
    <div style={{ width: "100%", maxWidth: 430, height: "100dvh" }}>
      <SenbonToriiWelcome locale={walkLocaleOf(context.globals)} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-welcome-phase]")).not.toBeNull();
  },
};
