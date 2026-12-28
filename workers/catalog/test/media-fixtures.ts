import { createHash } from "node:crypto";
import { expect } from "vitest";

// Complete two-pixel-square red images, encoded offline with libvips.
export const photos = {
  lossless: Uint8Array.from(atob("UklGRhwAAABXRUJQVlA4TA8AAAAvAUAAEAcQ/Y8CBiKi/wEA"), (c) => c.charCodeAt(0)),
  alpha: Uint8Array.from(atob("UklGRlwAAABXRUJQVlA4WAoAAAAQAAAAAQAAAQAAQUxQSAUAAAAAgICAgABWUDggMAAAANABAJ0BKgIAAgABQCYloAJ0ugH4AAOwAP7y63/82BXNc+/3/9Lg/S4P0uD/0pAAAA=="), (c) => c.charCodeAt(0)),
  jpeg: Uint8Array.from(atob("/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgj/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABykX//Z"), (c) => c.charCodeAt(0)),
  png: Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAE0lEQVQImWP4z8DwnwGM/zMwAAAf7gP9qS/A4gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0)),
  webp: Uint8Array.from(atob("UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA="), (c) => c.charCodeAt(0)),
  avif: Uint8Array.from(atob("AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAAA+gABAAAAAAAAACQAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABhdjAxAAAAAA5waXRtAAAAAAABAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAAAIAAAACAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAsbWRhdBIACgc4ADaQENBpMhcZQmMEwAA0AACQQMkcYUuNGtYQVLH7IA=="), (c) => c.charCodeAt(0)),
  gif: Uint8Array.from(atob("R0lGODlhAgACAIAAAExpcf8AACH5BAUAAAAALAAAAAACAAIAAAICjFMAOw=="), (c) => c.charCodeAt(0)),
};

// Two 16x16 solid frames (red then blue), encoded offline with avifenc.
export const avifSequence = Uint8Array.from(atob(
  "AAAALGZ0eXBhdmlzAAAAAGF2aWZhdmlzbXNmMWlzbzhtaWYxbWlhZk1BMUEAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAA" +
  "cGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAPlAAAAKQAAAChpaW5mAAAA" +
  "AAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAEAAAABAAAAAQcGl4" +
  "aQAAAAADCAgIAAAADGF2MUOBIAAAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAACxm1vb3YA" +
  "AAB4bXZoZAEAAAAAAAAA51fZSwAAAADnV9lLAAAAHv//////////AAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAA" +
  "AQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAJGdHJhawAAAGh0a2hkAQAAAQAAAADn" +
  "V9lLAAAAAOdX2UsAAAABAAAAAP//////////AAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAA" +
  "AAAAQAAAAAAQAAAAEAAAAAAALGVkdHMAAAAkZWxzdAEAAAEAAAABAAAAAAAAAAIAAAAAAAAAAAABAAAAAAGqbWRpYQAAACxt" +
  "ZGhkAQAAAAAAAADnV9lLAAAAAOdX2UsAAAAeAAAAAAAAAAJVxAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAA" +
  "AAABVW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAARVzdGJs" +
  "AAAAlXN0c2QAAAAAAAAAAQAAAIVhdjAxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABCkFPTSBD" +
  "b2RpbmcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAADGF2MUOBIAAAAAAAE2NvbHJuY2x4AAEADQAGgAAAABBjY3N0AAAA" +
  "AHwAAAAAAAAYc3R0cwAAAAAAAAABAAAAAgAAAAEAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAIAAAABAAAAHHN0c3oAAAAAAAAA" +
  "AAAAAAIAAAApAAAAPgAAABRzdGNvAAAAAAAAAAEAAAPlAAAAFHN0c3MAAAAAAAAAAQAAAAEAAABvbWRhdBIACgwgAAABn/m1" +
  "8kBDQaQyFxAAqgAggggkEEg5UJ82XrDPzEqslZnAEgAyOjADgID9+HqoAOOOOJBAKAACEpyIwNx1hs+4HiMF5//HhMnix2OM" +
  "9n8goTgdedXYvswdGMQpsBmHfho=",
), (c) => c.charCodeAt(0));

export const signingKey = "A".repeat(64);
export const relay = { "x-egress-response": "relayed-upstream", "content-type": "image/png" };

export function imageKey(id: string, stored: string, work = "42", plan = "h160"): string {
  const hash = createHash("sha256").update(stored).digest("hex");
  return `v2/${work}/${encodeURIComponent(id)}/${hash}/${plan}`;
}

export function flyUrl(path: string, plan = "h160"): string {
  return `https://animichi-anitabi-egress.fly.dev/anitabi/thumb/${plan}/${btoa(path).replace(/=+$/, "").replaceAll("+", "-").replaceAll("/", "_")}`;
}

export async function expectPlaceholder(res: Response): Promise<void> {
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(res.headers.get("Content-Type")).toBe("image/png");
  expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  const body = new Uint8Array(await res.arrayBuffer());
  expect([...body.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect([...body.slice(-8)]).toEqual([73, 69, 78, 68, 174, 66, 96, 130]);
  expect(body).not.toEqual(photos.png);
}
