/**
 * @vitest-environment jsdom
 *
 * SUT: the `FieldWalkSurface` Storybook play functions themselves, executed
 * through the portable-stories harness against the real preview annotations
 * — every play must pass across ALL THREE toolbar locales (ja/zh/en), the
 * exact contract the locale-broken hardcoded strings violated in r1 (B7).
 */

import { describe, it } from "vitest";
import { composeStories, setProjectAnnotations } from "@storybook/react-vite";
import * as previewAnnotations from "../../../.storybook/preview";
import * as stories from "../../../src/components/field-walk/FieldWalkSurface.stories";

setProjectAnnotations([previewAnnotations]);
const composed = composeStories(stories);

const LOCALES = ["ja", "zh", "en"] as const;
const PLAYED = ["Rest", "MountainOfflineQueued", "ProximityArrival", "ErrorRetry", "StopSwitcherTapTargets"] as const;

describe("FieldWalkSurface play functions pass across ja, zh and en", () => {
  for (const storyName of PLAYED) {
    for (const locale of LOCALES) {
      it(`${storyName} play passes in ${locale}`, async () => {
        const story = composed[storyName];
        await story.run({ globals: { locale } });
      });
    }
  }
});
