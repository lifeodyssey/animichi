/**
 * The v4 toolbar environment for Storybook (FE-T1): one module owns how the
 * four matrix dimensions — palette, appearance, locale, viewport — land on
 * the preview document, so `preview.tsx` stays a wiring table and the
 * attribute contract has one home.
 *
 * Contract with `src/styles/v4-tokens.css`:
 * - `data-palette` selects `torii` (default), `sora` or `shinryoku`; torii is
 *   the `:root` default, so the attribute is only meaningful for the alternates.
 * - `data-appearance="dark"` flips the night token layer; absence is day.
 * - `<html lang>` follows the locale toolbar one-to-one (`ja`, `zh`, `en`).
 *   The ticket sketched a `zh-CN` mapping; the app's established contract
 *   keys on the locale code itself — `v4-tokens.css`'s zh font stack is an
 *   exact `:root[lang="zh"]` attribute match, `LocaleProvider` writes the
 *   locale code verbatim, and `i18n/document-lang.ts` reads it back as the
 *   locale — so `zh-CN` would corrupt that contract and silently disable
 *   the zh font stack inside the workshop. `zh` is valid BCP-47; the
 *   workshop mirrors production instead.
 * Compatibility: legacy third-generation stories read `data-theme="night"`
 * (`.claude` chat review surfaces, `theme` toolbar global, `Night*` story
 * names); a dark appearance therefore also stamps `data-theme="night"`.
 */

import type { Decorator } from "@storybook/react-vite";
import { useEffect } from "react";

export type V4Palette = "torii" | "sora" | "shinryoku";
export type V4Appearance = "light" | "dark";

export function fieldOf(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value ? (value as Record<string, unknown>)[key] : undefined;
}

export function globalOf(context: unknown, key: string): unknown {
  return fieldOf(fieldOf(context, "globals"), key);
}

export function paletteOf(context: unknown): V4Palette {
  const palette = globalOf(context, "palette");
  return palette === "sora" || palette === "shinryoku" ? palette : "torii";
}

export function appearanceOf(context: unknown): V4Appearance {
  return globalOf(context, "appearance") === "dark" ? "dark" : "light";
}

export function stringFieldOf(context: unknown, key: string): string {
  const value = fieldOf(context, key);
  return typeof value === "string" ? value : "";
}

function storyNameOf(context: unknown): string {
  return stringFieldOf(context, "name");
}

/* A story is in the night review posture when the v4 appearance is dark, the
 * legacy `theme` global is `night`, or the story follows the `Night*` naming
 * convention (e.g. ClarifyCard's NightDetails) — the first two are explicit,
 * the third is the repo's pre-v4 review path. */
export function isNightPosture(context: unknown): boolean {
  if (appearanceOf(context) === "dark") return true;
  if (globalOf(context, "theme") === "night") return true;
  return storyNameOf(context).startsWith("Night");
}

function setAttribute(name: string, value: string): () => void {
  const root = document.documentElement;
  const previous = root.getAttribute(name);
  root.setAttribute(name, value);
  return () => {
    if (previous === null) root.removeAttribute(name);
    else root.setAttribute(name, previous);
  };
}

function clearAttribute(name: string): () => void {
  const root = document.documentElement;
  const previous = root.getAttribute(name);
  root.removeAttribute(name);
  return () => {
    if (previous !== null) root.setAttribute(name, previous);
  };
}

/* Attribute application for one dimension pair. `data-palette` is stamped
 * always (the attribute doubles as workshop documentation of the active
 * palette), `data-appearance` only in dark, and `data-theme="night"` rides
 * the combined night posture for legacy surfaces. */
function langOf(context: unknown): string {
  const locale = globalOf(context, "locale");
  return typeof locale === "string" && /^(ja|zh|en)$/u.test(locale) ? locale : "ja";
}

function applyEnvironment(context: unknown): () => void {
  const undo: (() => void)[] = [
    setAttribute("lang", langOf(context)),
    setAttribute("data-palette", paletteOf(context)),
    appearanceOf(context) === "dark" ? setAttribute("data-appearance", "dark") : clearAttribute("data-appearance"),
    isNightPosture(context) ? setAttribute("data-theme", "night") : clearAttribute("data-theme"),
  ];
  return () => { for (const restore of undo) restore(); };
}

export const WithV4Environment: Decorator = (Story, context) => {
  useEffect(() => applyEnvironment(context), [context]);
  return <Story />;
};
