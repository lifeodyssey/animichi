/**
 * The tile endpoint constants shared by every basemap style. The bucket
 * stays private; the edge Worker proxies only this prefix
 * (workers/api/src/proxy/tiles.ts).
 */

/** Same-origin R2 proxy base. */
export const TILE_ASSET_BASE_URL = "/tiles";
export const TILE_GLYPH_URL = `${TILE_ASSET_BASE_URL}/fonts/{fontstack}/{range}.pbf`;
export const TILE_SPRITE_URL = `${TILE_ASSET_BASE_URL}/sprites/v4/light`;
export const TILE_PMTILES_URL = "/tiles/japan.pmtiles";
export const TILE_ZXY_URL = "/tiles/{z}/{x}/{y}.mvt";

/** `pmtiles` reads the range-served archive directly; `worker` hits the ZXY endpoint. */
export type TileSourceMode = "pmtiles" | "worker";
