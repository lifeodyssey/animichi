import type { AnitabiImagePlan } from "@animichi/contract/anitabi-display";
import { ANITABI_EGRESS_BASE_URL } from "../ingest/anitabi-egress";

// Examine the literal path before URL normalization can remove dot segments or
// translate backslashes. Only the pathname is an asset in the egress protocol.
const SOURCE = /^(?:https?:\/\/image\.anitabi\.cn(?::(?:80|443))?)?(\/[^?#]*)/i;
const BARE_SCREENSHOT = /^screenshot\/[^?#]+$/i;
const SEGMENT = /^[A-Za-z0-9._~-]+$/;

export function originPullUrl(stored: string, plan: AnitabiImagePlan): string | null {
  const source = BARE_SCREENSHOT.test(stored) ? `/${stored}` : stored;
  const path = SOURCE.exec(source)?.[1];
  if (!path || !path.slice(1).split("/").every(safeSegment)) return null;
  if (!source.startsWith("/") && URL.parse(source)?.port !== "") return null;
  const asset = btoa(path).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return `${ANITABI_EGRESS_BASE_URL}/anitabi/thumb/${plan}/${asset}`;
}

function safeSegment(part: string): boolean {
  return part !== "." && part !== ".." && SEGMENT.test(part);
}
