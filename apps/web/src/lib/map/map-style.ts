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
import type { ExpressionSpecification, StyleSpecification } from "maplibre-gl";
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

const DEV_MOCK_TILEJSON_URL = "https://tiles.openfreemap.org/planet";
const DEV_MOCK_GLYPHS_URL = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
const DEV_MOCK_SOURCE = "openmaptiles";
const JA_NAME: ExpressionSpecification = ["coalesce", ["get", "name:ja"], ["get", "name"]];
const NOTO_REGULAR = ["Noto Sans Regular"];
const NOTO_BOLD = ["Noto Sans Bold"];

const DEV_MOCK_BASE_LAYERS: StyleSpecification["layers"] = [
  { id: "background", type: "background", paint: { "background-color": "#f5f1eb" } },
  { id: "landuse", type: "fill", source: DEV_MOCK_SOURCE, "source-layer": "landuse", paint: { "fill-color": ["match", ["get", "class"], "residential", "#f3eee4", "commercial", "#f0e9dc", "industrial", "#ece8dd", "school", "#efe9d6", "hospital", "#efe2db", "park", "#e0e8d1", "cemetery", "#e2e7d3", "wood", "#dae4cd", "grass", "#e2ead6", "#f2ede3"], "fill-opacity": 0.85 } },
  { id: "landcover", type: "fill", source: DEV_MOCK_SOURCE, "source-layer": "landcover", paint: { "fill-color": ["match", ["get", "class"], "wood", "#d8e3ca", "grass", "#e1e9d5", "farmland", "#ebe5ce", "sand", "#eae1ca", "rock", "#e7e1d4", "scrub", "#dfe8d1", "#e6e6d8"], "fill-opacity": 0.55 } },
  { id: "park", type: "fill", source: DEV_MOCK_SOURCE, "source-layer": "park", paint: { "fill-color": "#dce6cf", "fill-opacity": 0.75 } },
  { id: "water", type: "fill", source: DEV_MOCK_SOURCE, "source-layer": "water", paint: { "fill-color": "#c5d9df" } },
  { id: "waterway", type: "line", source: DEV_MOCK_SOURCE, "source-layer": "waterway", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#b5cdd6", "line-width": ["interpolate", ["exponential", 1.3], ["zoom"], 9, 0.5, 14, 2.2, 18, 8] } },
  { id: "building", type: "fill", source: DEV_MOCK_SOURCE, "source-layer": "building", minzoom: 13, paint: { "fill-color": "#e9e2d5", "fill-outline-color": "#dcd3c1" } },
];

const DEV_MOCK_ROAD_LAYERS: StyleSpecification["layers"] = [
  { id: "road-path", type: "line", source: DEV_MOCK_SOURCE, "source-layer": "transportation", minzoom: 13, filter: ["match", ["get", "class"], ["path", "track"], true, false], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#e8dfcd", "line-width": ["interpolate", ["exponential", 1.3], ["zoom"], 14, 0.6, 18, 3], "line-dasharray": [1.5, 1.2] } },
  { id: "road-minor", type: "line", source: DEV_MOCK_SOURCE, "source-layer": "transportation", minzoom: 12, filter: ["match", ["get", "class"], ["minor", "service"], true, false], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#fffaf0", "line-width": ["interpolate", ["exponential", 1.35], ["zoom"], 13, 1, 16, 4, 19, 14] } },
  { id: "road-secondary", type: "line", source: DEV_MOCK_SOURCE, "source-layer": "transportation", minzoom: 10, filter: ["match", ["get", "class"], ["secondary", "tertiary"], true, false], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#f2e2b8", "line-width": ["interpolate", ["exponential", 1.35], ["zoom"], 11, 1.2, 15, 4.5, 19, 16] } },
  { id: "road-major", type: "line", source: DEV_MOCK_SOURCE, "source-layer": "transportation", minzoom: 8, filter: ["match", ["get", "class"], ["motorway", "trunk", "primary"], true, false], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#ebcf8f", "line-width": ["interpolate", ["exponential", 1.35], ["zoom"], 9, 1.4, 14, 5, 19, 20] } },
  { id: "rail", type: "line", source: DEV_MOCK_SOURCE, "source-layer": "transportation", minzoom: 9, filter: ["match", ["get", "class"], ["rail", "transit"], true, false], paint: { "line-color": "#a99e8c", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.7, 15, 1.8, 18, 3.5], "line-dasharray": [3, 2] } },
];

const DEV_MOCK_LABEL_LAYERS: StyleSpecification["layers"] = [
  { id: "water-label-line", type: "symbol", source: DEV_MOCK_SOURCE, "source-layer": "water_name", filter: ["==", ["geometry-type"], "LineString"], layout: { "symbol-placement": "line", "text-field": JA_NAME, "text-font": NOTO_REGULAR, "text-size": 11 }, paint: { "text-color": "#6ba3ab", "text-halo-color": "#f7f3ea", "text-halo-width": 1.4 } },
  { id: "water-label-point", type: "symbol", source: DEV_MOCK_SOURCE, "source-layer": "water_name", filter: ["==", ["geometry-type"], "Point"], layout: { "text-field": JA_NAME, "text-font": NOTO_BOLD, "text-size": 12 }, paint: { "text-color": "#6ba3ab", "text-halo-color": "#f7f3ea", "text-halo-width": 1.4 } },
  { id: "road-label", type: "symbol", source: DEV_MOCK_SOURCE, "source-layer": "transportation_name", minzoom: 12, layout: { "symbol-placement": "line", "text-field": JA_NAME, "text-font": NOTO_REGULAR, "text-size": 10 }, paint: { "text-color": "#8a7e6d", "text-halo-color": "#faf7ec", "text-halo-width": 1.2 } },
  { id: "poi-station", type: "symbol", source: DEV_MOCK_SOURCE, "source-layer": "poi", minzoom: 13, filter: ["all", ["==", ["get", "class"], "railway"], ["has", "name"]], layout: { "text-field": JA_NAME, "text-font": NOTO_REGULAR, "text-size": 10 }, paint: { "text-color": "#6f6352", "text-halo-color": "#faf7ec", "text-halo-width": 1.2 } },
  { id: "place-city", type: "symbol", source: DEV_MOCK_SOURCE, "source-layer": "place", filter: ["match", ["get", "class"], ["city", "town"], true, false], layout: { "text-field": JA_NAME, "text-font": NOTO_BOLD, "text-size": ["interpolate", ["linear"], ["zoom"], 10, 12, 15, 18] }, paint: { "text-color": "#6a5d4c", "text-halo-color": "#faf7ec", "text-halo-width": 1.6 } },
  { id: "place-neighbourhood", type: "symbol", source: DEV_MOCK_SOURCE, "source-layer": "place", minzoom: 12, filter: ["match", ["get", "class"], ["village", "suburb", "quarter", "neighbourhood", "hamlet"], true, false], layout: { "text-field": JA_NAME, "text-font": NOTO_REGULAR, "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 16, 13] }, paint: { "text-color": "#7d7161", "text-halo-color": "#faf7ec", "text-halo-width": 1.4 } },
];

/** Dev-mock / local-review basemap: OpenFreeMap's OpenMapTiles vector tiles
 * repainted in the warm Kyoto Washi palette with Japanese-first labels, so the
 * showcase map reads like the artboard instead of stock saturated green/blue. */
export function createDevMockMapStyle(): StyleSpecification {
  return { version: 8, name: "animichi-dev-warm-washi", glyphs: DEV_MOCK_GLYPHS_URL, sources: { [DEV_MOCK_SOURCE]: { type: "vector", url: DEV_MOCK_TILEJSON_URL, attribution: ATTRIBUTION } }, layers: [...DEV_MOCK_BASE_LAYERS, ...DEV_MOCK_ROAD_LAYERS, ...DEV_MOCK_LABEL_LAYERS] };
}

/** The style a live canvas mounts: the self-hosted Protomaps archive in
 * production, the warm Kyoto Washi dev-mock basemap in dev-mock mode. */
export function createMapStyleInput(mode: TileSourceMode, tilePath: string = TILE_PMTILES_URL): StyleSpecification | string {
  if (__ANIMICHI_DEV_MOCK__) return createDevMockMapStyle();
  return styledSpec(mode, tilePath);
}
