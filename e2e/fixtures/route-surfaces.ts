import type { Page } from "@playwright/test";
import { chatDictFor } from "../../apps/web/src/features/chat/i18n";
import type { AnonymousVisitor } from "./anonymous-visitor";
import { SSE_HEADERS, chatStreamRecording, patchFinalFrame } from "./chat-stream";
import { openSavedRoute, plannedItinerary, stubPictures, type PlannedPlace } from "./saved-route";

/** The two places a visitor meets a route's map: the chat's route card and the saved route's page. */
const ja = chatDictFor("ja");

export type ShownRoute = Readonly<{
  places: readonly PlannedPlace[];
  /** Places the search found that the plan left out; only the chat draws them. */
  leftOut?: readonly Readonly<{ name: string; lat: number; lng: number }>[];
}>;

function routeAnswer({ places, leftOut = [] }: ShownRoute): string {
  const rows = leftOut.map((place, index) => ({ ...place, id: `x${String(index)}` }));
  return patchFinalFrame(chatStreamRecording("search"), (envelope) => ({ ...envelope, data: { itinerary: plannedItinerary(places), results: { rows } } }));
}

export async function askForRoute(page: Page, visitor: AnonymousVisitor, route: ShownRoute): Promise<void> {
  await stubPictures(page);
  await page.route("**/v1/chat", (request) => request.fulfill({ status: 200, headers: SSE_HEADERS, body: routeAnswer(route) }));
  await visitor.stubSignedOutSession();
  await visitor.enterChat();
  await page.getByRole("textbox").fill("ユーフォのルートを組んで");
  await page.getByRole("button", { name: ja.send }).click();
  await page.getByRole("button", { name: ja.departure.autoChip }).click();
}

export const ROUTE_SURFACES = [
  { name: "the chat's route card", card: "article[data-intent=plan_route]", show: askForRoute },
  { name: "a saved route's page", card: "main", show: (page: Page, _visitor: AnonymousVisitor, route: ShownRoute) => openSavedRoute(page, route) },
] as const;
