import type { Page, Route } from "@playwright/test";

/**
 * A basemap with nothing on it, so a map can finish loading without the tile
 * bucket: one valid PMTiles v3 archive (its directory may not be empty, so it
 * names a single world tile) and the sprite the style asks for.
 */
const HEADER_BYTES = 127;
const UNCOMPRESSED = 1;
const VECTOR_TILES = 1;
const WORLD_TILE = Buffer.from("GiB4AgoFZWFydGgSEhgDIg4JAAAagEAAAIBA/z8ADyiAIA==", "base64");
const BLANK_SPRITE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
/** One entry: tile 0, run length 1, its byte length, offset 0 (stored plus one). */
const DIRECTORY = Buffer.from([1, 0, 1, WORLD_TILE.length, 1]);
const METADATA = Buffer.from("{}");

function header(): Buffer {
  const bytes = Buffer.alloc(HEADER_BYTES);
  bytes.write("PMTiles", 0, "ascii");
  bytes.writeUInt8(3, 7);
  const metadataAt = HEADER_BYTES + DIRECTORY.length;
  const tilesAt = metadataAt + METADATA.length;
  const sections = [HEADER_BYTES, DIRECTORY.length, metadataAt, METADATA.length, tilesAt, 0, tilesAt, WORLD_TILE.length, 1, 1, 1];
  sections.forEach((value, index) => { bytes.writeBigUInt64LE(BigInt(value), 8 + index * 8); });
  Buffer.from([1, UNCOMPRESSED, UNCOMPRESSED, VECTOR_TILES, 0, 15]).copy(bytes, 96);
  [-1800000000, -850000000, 1800000000, 850000000].forEach((value, index) => { bytes.writeInt32LE(value, 102 + index * 4); });
  return bytes;
}

const ARCHIVE = Buffer.concat([header(), DIRECTORY, METADATA, WORLD_TILE]);

function serveArchive(route: Route): Promise<void> {
  const range = /bytes=(\d+)-(\d+)/u.exec(route.request().headers().range ?? "");
  const from = Number(range?.[1] ?? 0);
  const body = ARCHIVE.subarray(from, Number(range?.[2] ?? ARCHIVE.length) + 1);
  const contentRange = `bytes ${String(from)}-${String(from + body.length - 1)}/${String(ARCHIVE.length)}`;
  return route.fulfill({ status: 206, body, headers: { "content-range": contentRange, "content-type": "application/octet-stream" } });
}

export async function stubBlankBasemap(page: Page): Promise<void> {
  await page.route("**/tiles/fonts/**", (route) => route.fulfill({ status: 204 }));
  await page.route("**/tiles/sprites/**/*.json", (route) => route.fulfill({ json: {} }));
  await page.route("**/tiles/sprites/**/*.png", (route) => route.fulfill({ body: BLANK_SPRITE_PNG, contentType: "image/png" }));
  await page.route("**/tiles/*.pmtiles", serveArchive);
}

export async function stubBasemapOutage(page: Page): Promise<void> {
  await page.route("**/tiles/**", (route) => route.fulfill({ status: 404, body: "" }));
}
