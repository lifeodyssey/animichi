/**
 * The shared basemap style: the one MapLibre style every basemap in the app
 * paints with. Extracted from the retired map-spike demo (issue #842's
 * `src/lib/map/` home); the bubble-map consumer retired with the 3rd-gen
 * surface (FE-T4), and the v4 `PointMapCanvas` is the live mount.
 *
 * MapLibre's style spec takes no CSS variables, so the palette literals live
 * here in one import-free module family (`map-colors.ts` holds the ground
 * pair), a seam the browser-side style and the Node-side test can share.
 */

import { LIGHT, type Flavor, layers } from "@protomaps/basemaps";
import type { StyleSpecification } from "maplibre-gl";
import { MAP_BASEMAP_BACKGROUND, MAP_BASEMAP_EARTH } from "./map-colors";
import {
  TILE_GLYPH_URL,
  TILE_PMTILES_URL,
  TILE_SPRITE_URL,
  TILE_ZXY_URL,
  type TileSourceMode,
} from "./tile-endpoints";

/** The attribution line every basemap in the app carries — exported so the
 * quiet empty map shell can echo the exact credit a live basemap would
 * render (FE-T4 r2 B4), never a re-typed copy. */
export const MAP_ATTRIBUTION = "© OpenStreetMap contributors, Protomaps";
const ATTRIBUTION = MAP_ATTRIBUTION;
const SOURCE_ID = "protomaps";

const workerSource = () => {
  return { type: "vector" as const, tiles: [TILE_ZXY_URL], minzoom: 0, maxzoom: 15, attribution: ATTRIBUTION };
};

const pmtilesSource = (tilePath: string) => {
  return { type: "vector" as const, url: `pmtiles://${tilePath}`, attribution: ATTRIBUTION };
};

// This flavor mirrors the direction-E tokens — cream card ground, leaf
// greens, teal water, brown labels.
const animichiLight: Flavor = {
  ...LIGHT,
  background: MAP_BASEMAP_BACKGROUND,
  earth: MAP_BASEMAP_EARTH,
  park_a: "#cfe3c4",
  park_b: "#a5d6a0",
  hospital: "#eadfd8",
  industrial: "#dde3dd",
  school: "#e8e2cf",
  wood_a: "#c4ddb6",
  wood_b: "#93cf95",
  pedestrian: "#eae4d2",
  scrub_a: "#cfe0c2",
  scrub_b: "#a3d3ad",
  sand: "#e6e1cc",
  beach: "#ece6cf",
  water: "#7fd4cb",
  zoo: "#cfe4d2",
  military: "#e2ddce",
  pier: "#e0dac6",
  buildings: "#ddd7c4",
  tunnel_other_casing: "#ded7c6",
  tunnel_minor_casing: "#ded7c6",
  tunnel_link_casing: "#ded7c6",
  tunnel_major_casing: "#ded7c6",
  tunnel_highway_casing: "#ded7c6",
  tunnel_other: "#d4cdb8",
  tunnel_minor: "#d4cdb8",
  tunnel_link: "#d4cdb8",
  tunnel_major: "#d4cdb8",
  tunnel_highway: "#d4cdb8",
  minor_service_casing: "#ded7c6",
  minor_casing: "#ded7c6",
  link_casing: "#ded7c6",
  major_casing_late: "#ded7c6",
  highway_casing_late: "#ded7c6",
  other: "#efeada",
  minor_service: "#efeada",
  minor_a: "#efeada",
  minor_b: "#fdfbf3",
  major_casing_early: "#ded7c6",
  highway_casing_early: "#ded7c6",
  railway: "#b0a898",
  boundaries: "#b8b09c",
  bridges_other_casing: "#ded7c6",
  bridges_minor_casing: "#ded7c6",
  bridges_link_casing: "#ded7c6",
  bridges_major_casing: "#ded7c6",
  bridges_highway_casing: "#ded7c6",
  bridges_other: "#efeada",
  bridges_major: "#f8f5ea",
  roads_label_minor: "#8a7f70",
  roads_label_minor_halo: "rgba(250,247,236,0.85)",
  roads_label_major: "#7d7263",
  roads_label_major_halo: "rgba(250,247,236,0.85)",
  ocean_label: "#3f9e94",
  subplace_label: "#93887a",
  subplace_label_halo: "rgba(250,247,236,0.85)",
  city_label: "#6b5f4e",
  city_label_halo: "rgba(250,247,236,0.85)",
  state_label: "#a99e88",
  state_label_halo: "rgba(250,247,236,0.85)",
  country_label: "#8a7f6c",
  pois: undefined,
  landcover: {
    barren: "#e6e0c8",
    farmland: "#e9e3c6",
    forest: "#b5d9a8",
    glacier: "#eef0ea",
    grassland: "#cfe3bd",
    scrub: "#c2dcb2",
    urban_area: "#ece7d6",
  },
};

/** Dev mock mode has no tile server: a plain ground lets MapLibre go ready
 * with the same overlay markers and zero failed tile requests. */
export function createOfflineMapStyle(): StyleSpecification {
  return {
    version: 8,
    name: "animichi-map-offline",
    sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": MAP_BASEMAP_BACKGROUND } }],
  };
}

function styledSpec(mode: TileSourceMode, tilePath: string): StyleSpecification {
  return {
    version: 8,
    name: "animichi-basemap",
    glyphs: TILE_GLYPH_URL,
    sprite: TILE_SPRITE_URL,
    sources: { [SOURCE_ID]: mode === "worker" ? workerSource() : pmtilesSource(tilePath) },
    layers: layers(SOURCE_ID, animichiLight, { lang: "ja" }),
  };
}

export const createMapStyle = (mode: TileSourceMode, tilePath: string = TILE_PMTILES_URL): StyleSpecification => {
  return __ANIMICHI_DEV_MOCK__ ? createOfflineMapStyle() : styledSpec(mode, tilePath);
};

/** Keyless public vector basemap used when no self-hosted tile archive is
 * reachable (dev-mock captures, local review): OpenFreeMap Liberty carries
 * Japanese roads, rail lines, rivers and station labels with no API key. */
export const OPENFREEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

/** The style a live canvas mounts: the self-hosted Protomaps archive in
 * production, the keyless OpenFreeMap Liberty basemap in dev-mock mode. */
export function createMapStyleInput(mode: TileSourceMode, tilePath: string = TILE_PMTILES_URL): StyleSpecification | string {
  if (__ANIMICHI_DEV_MOCK__) return OPENFREEMAP_STYLE_URL;
  return styledSpec(mode, tilePath);
}
