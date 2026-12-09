import { describe, expect, it } from "vitest";
import { cardPalette } from "./card-palette";
import { oneFamilyGradient, type OneFamilyGradient } from "./one-family-gradient";

/**
 * SUT: the share card's palette measure, `cardPalette`. Whatever hue a
 * gradient starts from, and however far within one family it turns, it stays
 * one colour family: the measure must never find three hue families in it.
 * Every 5° of the wheel, turning 0°, 10° or 15°, across, down and diagonal.
 */
const MIN_HUE_FAMILIES = 3;
const HUES = Array.from({ length: 72 }, (_, step) => step * 5);
const GRADIENTS: OneFamilyGradient[] = HUES.flatMap((hue) =>
  [0, 10, 15].flatMap((hueTurn) => (["across", "down", "diagonal"] as const).map((direction) => ({ hue, hueTurn, direction }))),
);

describe("a gradient within one colour family", () => {
  it.each(GRADIENTS)("starting at $hue° and turning $hueTurn°, $direction, has fewer than three hue families", (gradient) => {
    expect(cardPalette(oneFamilyGradient(gradient)).hueFamilies).toBeLessThan(MIN_HUE_FAMILIES);
  });
});
