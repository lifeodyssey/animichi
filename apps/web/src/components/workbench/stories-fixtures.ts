/**
 * Showcase fixtures for the workbench stories (V2): the Japanese first
 * message a pilgrim actually types, the fox's calm reply, one visibly
 * inline Tier-2 micro-block, and the curated Uji view they sit on. Kept
 * out of the story files so the showcase story, the state gallery and any
 * future baselines share exactly one picture of the conversation.
 */

import type { MicroBlock } from "@animichi/contract";
import { sessionViewOf } from "../../features/pilgrimage-stage/stories-fixtures";
import type { WorkbenchMessage } from "./ChatTranscript";
import type { ItinerarySessionView } from "../../features/itinerary-session/contract";

/** The showcase micro-block: the transit strip between the first two Uji
 * stops, inline in the conversation stream. */
export function showcaseMicroBlocks(): readonly MicroBlock[] {
  return [{ kind: "TransitWalkStrip", transitMinutes: 12, walkMinutes: 9 }];
}

/** The showcase conversation: the pilgrim's Japanese ask and the fox's
 * calm answer naming the half-day Uji plan. */
export function showcaseMessages(): readonly WorkbenchMessage[] {
  return [
    { id: "t-1", role: "user", text: "宇治でユーフォの聖地を半日で回りたい" },
    { id: "t-2", role: "assistant", text: "承知しました。宇治橋と平等院を中心に、半日で回れる順番に整えました。京阪宇治駅から歩いて巡れます。" },
  ];
}

/** The showcase session view: curated Uji stops plus the inline strip. */
export function showcaseView(): ItinerarySessionView {
  return sessionViewOf({ microBlocks: showcaseMicroBlocks() });
}
