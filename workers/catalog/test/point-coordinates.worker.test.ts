import { describe, expect, it } from "vitest";
import { pointCoordinates } from "../src/enrich/point-coordinates";

/**
 * The one reading of "does this raw Anitabi point have a usable position",
 * shared by the ingest (`parseAnitabiPoints`) and both previews. One degree of 0
 * is a place; a missing, blank, non-numeric or off-the-globe value is not, and
 * neither is (0, 0), which the publish gate never accepts as a filming location.
 */

describe("pointCoordinates", () => {
  it.each([
    ["the official geo pair", { geo: [34.8915, 135.8078] }, { latitude: 34.8915, longitude: 135.8078 }],
    ["numeric strings in the geo pair", { geo: ["34.8898", " 135.8071 "] }, { latitude: 34.8898, longitude: 135.8071 }],
    ["the legacy lat/lng pair", { lat: 35.1, lng: 139.2 }, { latitude: 35.1, longitude: 139.2 }],
    ["a latitude of 0", { geo: [0, 135.8] }, { latitude: 0, longitude: 135.8 }],
    ["a longitude of 0", { geo: [34.8, 0] }, { latitude: 34.8, longitude: 0 }],
    ["the extremes of the globe", { geo: [-90, 180] }, { latitude: -90, longitude: 180 }],
  ])("reads %s", (_name, point, expected) => {
    expect(pointCoordinates(point)).toEqual(expected);
  });

  it.each([
    ["no position at all", {}],
    ["a geo that is not an array", { geo: "not-an-array" }],
    ["a geo with one element", { geo: [34.8] }],
    ["an empty string", { geo: ["", 135.8] }],
    ["a null", { geo: [34.8, null] }],
    ["a false", { geo: [false, 135.8] }],
    ["a NaN", { geo: [Number.NaN, 135.8] }],
    ["an Infinity", { geo: [34.8, Number.POSITIVE_INFINITY] }],
    ["a non-numeric string", { geo: ["north", 135.8] }],
    ["a latitude above 90", { geo: [90.0001, 135.8] }],
    ["a latitude below -90", { geo: [-91, 135.8] }],
    ["a longitude above 180", { geo: [34.8, 180.5] }],
    ["a longitude below -180", { geo: [34.8, -181] }],
    ["only one legacy degree", { lat: 35.1 }],
    ["both degrees 0 (null island, what an upstream that zero-fills sends)", { geo: [0, 0] }],
    ["both degrees 0 as numeric strings", { geo: ["0", "0.0"] }],
    ["both legacy degrees 0", { lat: 0, lng: 0 }],
  ])("finds none for %s", (_name, point) => {
    expect(pointCoordinates(point)).toBeNull();
  });

  it("does not fall back to lat/lng when a geo pair is present but unusable", () => {
    expect(pointCoordinates({ geo: ["", ""], lat: 35.1, lng: 139.2 })).toBeNull();
  });
});
