import { HttpResponse } from "msw";
import type { JsonBodyType } from "msw";

export const jsonHeaders = { "content-type": "application/json" };

export function jsonError(status: number, code: string, message: string): HttpResponse<JsonBodyType> {
  return HttpResponse.json({ defined: true, code, status, message }, { status, headers: jsonHeaders });
}

/** Same 401 envelope the users Worker sends for an absent/expired credential. */
export function jsonUnauthorized(): HttpResponse<JsonBodyType> {
  return HttpResponse.json({ error: { code: "unauthorized", message: "Valid credentials required." } }, { status: 401, headers: jsonHeaders });
}
