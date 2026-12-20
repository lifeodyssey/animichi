/**
 * The basemap's ground colours, as literals.
 *
 * MapLibre's style spec takes no CSS variables, so these are strings in a
 * module of their own: `map-style.ts` paints with them, and a Node-side test
 * can compare against the same values. They used to be copied into the map
 * spike's E2E fixture by hand, and the copy silently went stale when #1642
 * retuned the flavour (#237, #1702) — a module with no imports of its own is
 * a seam the browser-side style and the test can share.
 */
export const MAP_BASEMAP_BACKGROUND = "#f2eee2";
export const MAP_BASEMAP_EARTH = "#ece7d6";
