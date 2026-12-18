/**
 * The history read's first request is `/messages?offset=0&limit=100`, and
 * Playwright matches a route string against the WHOLE URL — query included.
 * These cases pin that fact against the one `playwright-core` the suite is
 * locked to, so a glob silently falling back out of shape is caught here
 * rather than by a spec's replay counter never moving.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { anySessionMessagesRoute, messagesRoute } from "./conversation-routes.ts";

type UrlMatches = (baseURL: string, url: string, match: unknown) => boolean;

function lockedUrlMatches(): UrlMatches {
  const local = createRequire(import.meta.url);
  const fromPlaywright = createRequire(local.resolve("@playwright/test"));
  const { iso } = fromPlaywright("playwright-core/lib/coreBundle") as { iso: { urlMatches: UrlMatches } };
  return iso.urlMatches;
}

const BASE = "http://localhost:3000";
const SESSION = "01992000-0000-7000-8000-000000001337";
const BARE = `${BASE}/v1/conversations/${SESSION}/messages`;
const PAGINATED = `${BARE}?offset=0&limit=100`;

void test("the exact-ending glob matches the bare URL only, never the paginated read", () => {
  const urlMatches = lockedUrlMatches();
  assert.equal(urlMatches(BASE, BARE, `**/v1/conversations/${SESSION}/messages`), true);
  assert.equal(urlMatches(BASE, PAGINATED, `**/v1/conversations/${SESSION}/messages`), false);
  assert.equal(urlMatches(BASE, PAGINATED, "**/v1/conversations/*/messages"), false);
});

void test("the pathname predicates match the paginated read and the bare URL alike", () => {
  assert.equal(messagesRoute(SESSION)(new URL(PAGINATED)), true);
  assert.equal(messagesRoute(SESSION)(new URL(BARE)), true);
  assert.equal(anySessionMessagesRoute(new URL(PAGINATED)), true);
});

void test("the predicates answer for Playwright's own URL constructor input", () => {
  assert.equal(messagesRoute(SESSION)(new URL(`${BASE}/v1/conversations/other/messages?offset=0&limit=100`)), false);
  assert.equal(messagesRoute(SESSION)(new URL(`${BASE}/v1/conversations/${SESSION}/stream`)), false);
  assert.equal(anySessionMessagesRoute(new URL(`${BASE}/v1/conversations/x/messages/extra`)), false);
});
