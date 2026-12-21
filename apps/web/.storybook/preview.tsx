/**
 * Storybook 11 workshop preview (FE-T1): the v4 toolbar matrix —
 * 3 palettes (torii/sora/shinryoku) × light/dark × ja/zh/en × 6 owner-locked
 * viewports — wired in Storybook 11 format (`initialGlobals`, no legacy
 * `defaultValue` inside `toolbar`). The attribute application itself lives
 * in `v4-environment.ts`; legacy chat decorators are untouched so every
 * existing story keeps compiling and rendering exactly as before.
 */

import type { Decorator, Preview } from "@storybook/react-vite";
import { ChatReviewSurface } from "./chat-chrome/ChatReviewSurface";
import { StoryProviders } from "./chat-chrome/StoryProviders";
import { chatDictFor } from "../src/features/chat/i18n";
import { isLocale } from "../src/i18n/locales";
import { WithV4Environment, fieldOf, globalOf, stringFieldOf } from "./v4-environment";
import "../src/styles/globals.css";

function titleOf(context: unknown): string {
  return stringFieldOf(context, "title");
}

function argsOf(context: unknown): Record<string, unknown> {
  const args = fieldOf(context, "args");
  return typeof args === "object" && args !== null ? args as Record<string, unknown> : {};
}

function localeOf(context: unknown) {
  const locale = globalOf(context, "locale");
  return typeof locale === "string" && isLocale(locale) ? locale : "ja";
}

const withChatDict: Decorator = (Story, context) => {
  const args = argsOf(context);
  if (!titleOf(context).startsWith("Chat/") || !("dict" in args)) return <Story />;
  return <Story args={{ ...args, dict: chatDictFor(localeOf(context)) }} />;
};

const withProviders: Decorator = (Story, context) => (
  <StoryProviders locale={globalOf(context, "locale")}>
    <ChatReviewSurface title={titleOf(context)} viewport={fieldOf(fieldOf(context, "parameters"), "chatViewport")}><Story /></ChatReviewSurface>
  </StoryProviders>
);

/* Owner-locked responsive presets (FE-T1): the six widths every v4 surface
 * must hold without horizontal overflow. Keys are deliberately the widths —
 * the toolbar then reads as the matrix it verifies. */
const V4_VIEWPORTS = {
  "320se": { name: "320px · SE", styles: { width: "320px", height: "568px" }, type: "mobile" },
  "375iphone": { name: "375px · iPhone", styles: { width: "375px", height: "667px" }, type: "mobile" },
  "414plus": { name: "414px · Plus", styles: { width: "414px", height: "736px" }, type: "mobile" },
  "768ipad": { name: "768px · iPad", styles: { width: "768px", height: "1024px" }, type: "tablet" },
  "1024compact": { name: "1024px · Compact Desktop", styles: { width: "1024px", height: "768px" }, type: "desktop" },
  "1440wide": { name: "1440px · Wide Desktop", styles: { width: "1440px", height: "900px" }, type: "desktop" },
} as const;

const preview: Preview = {
  decorators: [WithV4Environment, withProviders, withChatDict],
  globalTypes: {
    palette: {
      description: "v4 seasonal palette (稲荷朱紅 × 京都和紙)",
      toolbar: {
        icon: "paintbrush",
        items: [
          { value: "torii", title: "鳥居 · torii (稲荷朱紅)" },
          { value: "sora", title: "空 · sora" },
          { value: "shinryoku", title: "深緑 · shinryoku" },
        ],
      },
    },
    appearance: {
      description: "v4 light/dark appearance (和紙昼 / 墨夜)",
      toolbar: {
        icon: "mirror",
        items: [
          { value: "light", title: "和紙昼 · light" },
          { value: "dark", title: "墨夜 · dark" },
        ],
      },
    },
    locale: {
      description: "UI locale",
      toolbar: { icon: "globe", items: [{ value: "ja", title: "日本語" }, { value: "zh", title: "中文" }, { value: "en", title: "English" }] },
    },
    theme: {
      description: "Legacy day/night token theme (3rd-gen surfaces)",
      toolbar: { icon: "mirror", items: [{ value: "day", title: "Day (legacy)" }, { value: "night", title: "Night (legacy)" }] },
    },
  },
  initialGlobals: { locale: "ja", theme: "day", palette: "torii", appearance: "light" },
  parameters: {
    layout: "padded",
    docs: { page: null },
    controls: { matchers: { color: /(background|color)$/i, date: /Date$/i } },
    viewport: { options: V4_VIEWPORTS },
    /* Component testing posture: stories render in an isolated iframe without
     * the page shell, so the three document-level rules (main landmark, h1,
     * region containment) can never pass here and are off — the addon itself
     * disables `region` for the same reason. Every component-level rule
     * (contrast, names, roles, keyboard) stays fully enforced. */
    a11y: {
      config: {
        rules: [
          { id: "landmark-one-main", enabled: false },
          { id: "page-has-heading-one", enabled: false },
          { id: "region", enabled: false },
        ],
      },
    },
  },
};

export default preview;
