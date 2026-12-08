import { declaredBodyTooLarge, readBoundedBody, type BodyProbe } from "../gateway/bounded-body.ts";
import { bodyTooLarge, gatewayRejection } from "../gateway/responses.ts";

const SESSION_ID_QUERY_KEY = "session_id";
const SESSION_ID_HEADER = "x-session-id";
export const MAX_BODY_BYTES = 1024;

function clientSessionIdRejection(): Response {
  return gatewayRejection("invalid_request", 400, "Client session ids are not accepted.");
}

function hasClientSessionId(payload: unknown): boolean {
  return typeof payload === "object" && payload !== null && !Array.isArray(payload) && SESSION_ID_QUERY_KEY in payload;
}

function parseBodyProbe(probe: BodyProbe): Response | null {
  if (probe.kind === "too_large") return bodyTooLarge();
  if (probe.bytes.byteLength === 0) return null;
  try {
    const payload: unknown = JSON.parse(new TextDecoder().decode(probe.bytes));
    return hasClientSessionId(payload) ? clientSessionIdRejection() : null;
  } catch {
    return clientSessionIdRejection();
  }
}

/** Refuse client-controlled session ids before any adoption write opens. */
export async function rejectClientSessionId(request: Request): Promise<Response | null> {
  const params = new URL(request.url).searchParams;
  if (params.has(SESSION_ID_QUERY_KEY) || request.headers.has(SESSION_ID_HEADER)) return clientSessionIdRejection();
  if (declaredBodyTooLarge(request, MAX_BODY_BYTES)) return bodyTooLarge();
  return parseBodyProbe(await readBoundedBody(request, MAX_BODY_BYTES));
}
