import { findAnimeOverview, mockPopular } from "./data";

export interface MockResponse {
  readonly status: number;
  readonly body: string;
}

const OVERVIEW_PREFIX = "/catalog/public/anime-overview/";

function notFoundOverview(): MockResponse {
  return { status: 404, body: JSON.stringify({ defined: true, code: "NOT_FOUND", status: 404, message: "anime overview not found" }) };
}

function badEncoding(): MockResponse {
  return { status: 400, body: JSON.stringify({ defined: true, code: "BAD_REQUEST", status: 400, message: "malformed anime id encoding" }) };
}

function popularResponse(): MockResponse {
  return { status: 200, body: JSON.stringify({ bangumi: mockPopular }) };
}

function decodeSegment(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

function overviewResponse(pathname: string): MockResponse | undefined {
  if (!pathname.startsWith(OVERVIEW_PREFIX)) return undefined;
  const bangumiId = decodeSegment(pathname.slice(OVERVIEW_PREFIX.length));
  if (bangumiId === undefined) return badEncoding();
  const overview = findAnimeOverview(bangumiId);
  return overview === undefined ? notFoundOverview() : { status: 200, body: JSON.stringify(overview) };
}

export function catalogMockResponse(pathname: string): MockResponse | undefined {
  if (pathname === "/catalog/public/popular") return popularResponse();
  return overviewResponse(pathname);
}
