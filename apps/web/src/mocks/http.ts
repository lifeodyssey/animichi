import { HttpResponse } from "msw";
import type { JsonBodyType } from "msw";

export const jsonHeaders = { "content-type": "application/json" };

export function jsonError(status: number, code: string, message: string): HttpResponse<JsonBodyType> {
  return HttpResponse.json({ defined: true, code, status, message }, { status, headers: jsonHeaders });
}
