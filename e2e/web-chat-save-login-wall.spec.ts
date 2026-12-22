import type { BrowserContext } from "@playwright/test";
import { expect, test, sendWorkbenchMessage, UJI_DRAFT } from "./fixtures/workbench";

/**
 * Browser ACs of the deferred save on the v4 workbench (FE-T3A replaces the
 * v1 login wall): a signed-in save posts straight to `/v1/users/saved-routes`
 * and claims the guest draft by device; a guest's save opens the magic-link
 * drawer instead of persisting anything; Escape cancels it; and no earlier
 * step of the happy path ever opens the wall.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  serviceWorkers: "block",
});

async function buildDraft(page: Parameters<typeof sendWorkbenchMessage>[0], visitor: { enterWorkbench: () => Promise<void> }): Promise<void> {
  await visitor.enterWorkbench();
  await sendWorkbenchMessage(page, "ユーフォ");
  await expect(page.getByRole("tabpanel", { name: "下書き" }).getByText("宇治橋")).toBeVisible();
}

/** Answer the save POST with a saved row and record the bodies. */
async function captureSaves(context: BrowserContext, bodies: unknown[]): Promise<void> {
  await context.route("**/v1/users/saved-routes", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        id: "11111111-1111-4111-8111-111111111111",
        title: "宇治の巡礼",
        point_ids: ["p1", "p2"],
        status: "saved",
        saved_at: "2026-07-28T00:00:00.000Z",
        updated_at: "2026-07-28T00:00:00.000Z",
      },
    });
  });
}

/** Record the guest-claim calls the save pipeline sends. */
async function captureClaims(context: BrowserContext, bodies: unknown[]): Promise<void> {
  await context.route("**/v1/v2/guest/claim", async (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
}

/* A shape-valid, never-expiring test JWT: the three segments decode, the
 * payload carries an exp far in the future, and nothing in it is a real
 * credential — the spec builds it at runtime so scanners read no token. */
function testJwt(): string {
  const segment = (value: object): string => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${segment({ alg: "EdDSA" })}.${segment({ exp: 4102444800 })}.${segment({ sig: "e2e" })}`;
}

test("a signed-in save posts the route and claims the guest draft — no drawer", async ({ page, context, workbenchVisitor }) => {
  const saves: unknown[] = [];
  const claims: unknown[] = [];
  await captureSaves(context, saves);
  await captureClaims(context, claims);
  await page.route("**/v1/v2/auth/status", (route) => route.fulfill({ json: { status: "signed_in", accountId: "e2e-account" } }));
  /* The identity chain must be CONSISTENT: a signed-in v2 verdict means the
   * auth SDK also answers a live session — stubbing a 401 here would send
   * every turn down the anonymous challenge path, which has no widget in a
   * signed-in workbench (by design) and would stall the full Turnstile wait. */
  /* The token must decode like a real session JWT: the cache reads the
   * exp claim, and a token without one is treated as no session at all —
   * which is exactly the anonymous-path stall this test used to hit. It is
   * built rather than written so the secret scanner never mistakes the
   * fixture for a credential. */
  const sessionJwt = testJwt();
  await page.route("**/api/auth/get-session", (route) =>
    route.fulfill({
      headers: { "set-auth-jwt": sessionJwt },
      json: { session: { token: sessionJwt }, user: { id: "e2e-user", email: "fan@example.com" } },
    }),
  );
  await workbenchVisitor.stubReplayStream();
  await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
  const mounted = page.waitForResponse((response) => response.url().endsWith("/stream"));
  await page.goto("/chat");
  await mounted;
  await sendWorkbenchMessage(page, "ユーフォ");
  await expect(page.getByRole("tabpanel", { name: "下書き" }).getByText("宇治橋")).toBeVisible();
  await page.getByRole("button", { name: "旅程を保存する" }).click();
  await expect.poll(() => saves.length).toBe(1);
  await expect.poll(() => claims.length).toBe(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("an anonymous save opens the magic-link drawer and persists nothing", async ({ page, context, workbenchVisitor }) => {
  const saves: unknown[] = [];
  await captureSaves(context, saves);
  await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
  await buildDraft(page, workbenchVisitor);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "旅程を保存する" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(saves).toEqual([]);
});

test("closing the drawer with Escape cancels the save — nothing persists", async ({ page, context, workbenchVisitor }) => {
  const saves: unknown[] = [];
  await captureSaves(context, saves);
  await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
  await buildDraft(page, workbenchVisitor);
  await page.getByRole("button", { name: "旅程を保存する" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(saves).toEqual([]);
});

test("sending the magic link forwards the visitor's email through the auth seam", async ({ page, context, workbenchVisitor }) => {
  const saves: unknown[] = [];
  const magicLinks: unknown[] = [];
  await captureSaves(context, saves);
  await page.route("**/api/auth/sign-in/magic-link", (route) => {
    magicLinks.push(route.request().postDataJSON());
    return route.fulfill({ json: { status: true } });
  });
  await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
  await buildDraft(page, workbenchVisitor);
  await page.getByRole("button", { name: "旅程を保存する" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("textbox", { name: /メール|email/iu }).fill("fan@example.com");
  await page.getByRole("button", { name: /ログインリンク|リンクを送|send/iu }).click();
  await expect.poll(() => magicLinks.length).toBe(1);
  expect(JSON.stringify(magicLinks[0])).toContain("fan@example.com");
  expect(saves).toEqual([]);
});

test("no happy-path step opens the login dialog before the save tap", async ({ page, workbenchVisitor }) => {
  await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
  await buildDraft(page, workbenchVisitor);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await sendWorkbenchMessage(page, "もう少しゆっくりにして");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
