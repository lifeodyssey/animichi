import type { Page } from "@playwright/test";

/** Node-hosted browser tests can stub SDK loading without importing DOM globals.
 *
 * The stubbed widget solves itself the moment it renders — exactly what the
 * real interaction-only widget does for the common non-interactive verdict:
 * production visitors never click anything, the token just arrives. Anything
 * less would make every remount stall on the held-token wait for a challenge
 * no harness can answer, which is not a shape production ever shows. */
export async function stubTurnstileSdk(page: Page): Promise<void> {
  await page.route("https://challenges.cloudflare.com/**", (route) => route.fulfill({
    contentType: "application/javascript",
    body: "window.turnstile = { render: (el, options) => { setTimeout(() => options.callback('e2e-turnstile-token'), 0); return 'e2e-widget'; }, reset: () => {}, remove: () => {} };",
  }));
}
