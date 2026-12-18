import { http, HttpResponse } from "msw";
import type { JsonBodyType } from "msw";
import { MOCK_ORIGIN } from "./data";
import { catalogHandlers } from "./handlers-catalog";
import { chatResourceHandlers } from "./handlers-chat";
import { userHandlers } from "./handlers-users";
import { jsonHeaders } from "./http";

function healthHandler(): HttpResponse<JsonBodyType> {
  return HttpResponse.json({ ok: true }, { headers: jsonHeaders });
}

function commonHandlers(origin: string) {
  return [http.get(`${origin}/healthz`, healthHandler)];
}

/** Browser-safe, contract-validated MSW handlers for the dev:mock mode. */
export function createMockHandlers(origin: string = MOCK_ORIGIN) {
  return [
    ...commonHandlers(origin),
    ...chatResourceHandlers(origin),
    ...catalogHandlers(origin),
    ...userHandlers(origin),
  ];
}
