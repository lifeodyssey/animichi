/**
 * @vitest-environment jsdom
 *
 * SUT: `sessionPreservedHref` — the pure URL rewrite that puts the minted
 * session id in the address bar and takes the one-shot handoff parameters
 * off it. These are the exact URLs a reload, a settings round trip or a
 * copied link can land on, so each input shape pins its own output.
 */

import { describe, expect, it } from "vitest";
import { sessionPreservedHref } from "../../../src/components/workbench/ChatWorkbenchRouteView";

const SESSION = "11111111-2222-3333-4444-555555555555";

describe("sessionPreservedHref", () => {
  it("sets the minted session on a bare chat URL", () => {
    expect(sessionPreservedHref("https://animichi.app/chat", SESSION, false)).toBe(`/chat?session=${SESSION}`);
  });

  it("keeps the locale parameter and the hash anchor while setting the session", () => {
    const href = sessionPreservedHref("https://animichi.app/chat?hl=zh#draft", SESSION, false);
    expect(href).toContain("hl=zh");
    expect(href).toContain(`session=${SESSION}`);
    expect(href.endsWith("#draft")).toBe(true);
  });

  it("strips the consumed one-shot handoff parameters q, pointIds and bangumiId", () => {
    /* Each of the three handoff params is consumed once at mount: leaving
     * any of them on the URL would replay the handoff into the resumed
     * session after a reload — bangumiId rides the directory entry exactly
     * like pointIds, so it comes off in the same edit. */
    const href = sessionPreservedHref("https://animichi.app/chat?q=uji&pointIds=p1,p2&bangumiId=2800&hl=ja", SESSION, false);
    expect(href).not.toContain("q=");
    expect(href).not.toContain("pointIds=");
    expect(href).not.toContain("bangumiId=");
    expect(href).toContain("hl=ja");
    expect(href).toContain(`session=${SESSION}`);
  });

  it("never overwrites the session the URL already carried", () => {
    /* A session arriving through `?session=` is the authority — the runtime
     * resumed it verbatim, so the rewrite leaves the URL's own id alone
     * even if it differs from the runtime's (it cannot, but the pure
     * function must not depend on that). */
    expect(sessionPreservedHref("https://animichi.app/chat?session=url-carried", SESSION, true)).toBe("/chat?session=url-carried");
  });

  it("still strips the handoff parameters when the session came from the URL", () => {
    const href = sessionPreservedHref("https://animichi.app/chat?session=url-carried&q=uji", SESSION, true);
    expect(href).toBe("/chat?session=url-carried");
  });

  it("returns an unchanged URL byte-for-byte when nothing needs rewriting", () => {
    const bare = sessionPreservedHref("https://animichi.app/chat?hl=ja", SESSION, true);
    expect(bare).toBe("/chat?hl=ja");
  });
});
