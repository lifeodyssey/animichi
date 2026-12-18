/**
 * The conversation endpoints as URL predicates. The history read is paginated
 * — its first request is `/messages?offset=0&limit=100` — and a glob that ends
 * exactly at `/messages` never matches it, because Playwright globs match the
 * whole URL, query string included. Matching by pathname covers the bare and
 * the paginated shapes alike.
 */
export const messagesRoute = (sessionId: string) => (url: URL): boolean =>
  url.pathname === `/v1/conversations/${sessionId}/messages`;

export const anySessionMessagesRoute = (url: URL): boolean =>
  /^\/v1\/conversations\/[^/]+\/messages$/u.test(url.pathname);
