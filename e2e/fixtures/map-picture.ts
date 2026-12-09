import { expect, type Page } from "@playwright/test";

/** A route's map as it is drawn: where its frame, its pins and its own button are. */
interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
export interface MapPicture { readonly frame: Box; readonly pins: readonly Box[]; readonly button: Box }

/** Where everything on the map is drawn, once all the pins are. */
export async function pictureOf(page: Page, pinCount: number): Promise<MapPicture> {
  await expect(page.locator(".chat-route-pin")).toHaveCount(pinCount);
  await expect(page.locator(".maplibregl-ctrl-attrib-button")).toBeVisible();
  return page.evaluate(() => {
    const boxes = (selector: string) => [...document.querySelectorAll(selector)].map((node) => {
      const { left, top, right, bottom } = node.getBoundingClientRect();
      return { left, top, right, bottom };
    });
    const only = (selector: string) => boxes(selector)[0] ?? { left: 0, top: 0, right: 0, bottom: 0 };
    return { frame: only(".chat-search-map"), pins: boxes(".chat-route-pin"), button: only(".maplibregl-ctrl-attrib-button") };
  });
}

const touching = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const inside = (a: Box, b: Box): boolean => a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;

export function overlapping({ pins }: MapPicture): string[] {
  return pins.flatMap((pin, index) => pins.slice(index + 1).flatMap((other, gap) => touching(pin, other) ? [`${String(index + 1)} and ${String(index + gap + 2)}`] : []));
}

/** The pins a visitor cannot see whole: past the edge, or under the map's button. */
export function obscured({ frame, pins, button }: MapPicture): number[] {
  return pins.flatMap((pin, index) => inside(pin, frame) && !touching(pin, button) ? [] : [index + 1]);
}

/** How much of the picture the route takes up, across or down, whichever is more. */
export function filled({ frame, pins }: MapPicture): number {
  const span = (near: "left" | "top", far: "right" | "bottom") =>
    (Math.max(...pins.map((pin) => pin[far])) - Math.min(...pins.map((pin) => pin[near]))) / (frame[far] - frame[near]);
  return Math.max(span("left", "right"), span("top", "bottom"));
}

/** Where in the picture each pin is, across and down. */
export function placed({ frame, pins }: MapPicture): number[] {
  return pins.flatMap((pin) => [pin.left - frame.left, pin.top - frame.top]);
}
