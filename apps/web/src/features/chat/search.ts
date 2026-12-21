import { stringParam } from "../../lib/search-params";

/** `/chat` entry search params: `?q=` (A2), `?session=` (A3), `?route=` (A2b);
 * `?bangumiId=`/`?pointIds=` are the Point-directory multi-select handoff
 * (FE-T3D): the directory links into the workbench with the visitor's picks
 * pre-loaded. */
export interface ChatSearch {
  readonly q?: string;
  readonly session?: string;
  readonly route?: string;
  readonly bangumiId?: string;
  readonly pointIds?: string;
}

const BANGUMI_ID_PATTERN = /^\d+$/;

/** A digit-only Bangumi id as its canonical string. The default JSON search
 * parser decodes `?bangumiId=123` as the number 123 and `?bangumiId="123"` as
 * a quoted string; both round-trip to the bare digit form the catalog expects. */
function bangumiIdParam(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  const text = stringParam(value)?.replace(/^"+|"+$/gu, "");
  return text !== undefined && BANGUMI_ID_PATTERN.test(text) ? text : undefined;
}

export function parseChatSearch(input: Record<string, unknown>): ChatSearch {
  return {
    q: stringParam(input.q),
    session: stringParam(input.session),
    route: stringParam(input.route),
    bangumiId: bangumiIdParam(input.bangumiId),
    pointIds: stringParam(input.pointIds),
  };
}
