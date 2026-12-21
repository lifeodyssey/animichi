/**
 * Pre-hydration theme init (FE-T3C), shipped as an inline <head> script from
 * the root route so EVERY page honors the stored v4 theme — the seasonal
 * palette and the light/dark appearance — before first paint, rather than
 * flashing the torii/system defaults and correcting on hydration.
 *
 * The script must be self-contained (it runs before any module loads), so its
 * `localStorage` reference lives inside the emitted string. That is the one
 * documented storage exception outside the adapter allowlist: the key itself
 * is owned by `features/config/lib/theme-storage.ts`, and every real read and
 * write goes through that adapter. The script mirrors the adapter's exact
 * contract: the single `animichi-theme` JSON document, the legacy `day` /
 * `night` migration, and the attribute shape `v4-tokens.css` consumes
 * (`data-palette` always, `data-appearance` only in dark, `data-theme` as the
 * legacy night/day mirror). `system` resolves against the OS color scheme at
 * boot, and invalid values fall back to the torii/light defaults silently —
 * a corrupt key must never break the page boot.
 */

import { THEME_STORAGE_KEY } from "../features/config/lib/theme-storage";

export const THEME_BOOTSTRAP_SCRIPT = `(function(){try{
var raw=localStorage.getItem("${THEME_STORAGE_KEY}");
var palette="torii",appearance="system";
if(raw!==null){
if(raw==="night"){appearance="dark";}else if(raw==="day"){appearance="light";}else{
try{var doc=JSON.parse(raw);
if(doc&&(doc.palette==="torii"||doc.palette==="sora"||doc.palette==="shinryoku"))palette=doc.palette;
if(doc&&(doc.appearance==="system"||doc.appearance==="light"||doc.appearance==="dark"))appearance=doc.appearance;
}catch(e){}}}
var dark=appearance==="dark"||(appearance==="system"&&typeof window.matchMedia==="function"&&window.matchMedia("(prefers-color-scheme: dark)").matches);
var root=document.documentElement;
root.dataset.palette=palette;
if(dark){root.dataset.appearance="dark";root.dataset.theme="night";}else{root.dataset.theme="day";}
}catch(e){}})();`;
