import type { StyleSpecification } from "maplibre-gl";

export const TEST_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#f7f1e3" } }],
};
