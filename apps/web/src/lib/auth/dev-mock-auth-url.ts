/** Current tab URL with `mockAuth=signed-in`, preserving route and query state. */
export function mockSignedInUrl(fallbackPath = "/"): string {
  const href = typeof window === "undefined" ? fallbackPath : window.location.href;
  const url = new URL(href, "http://localhost");
  url.searchParams.set("mockAuth", "signed-in");
  return `${url.pathname}${url.search}${url.hash}`;
}
