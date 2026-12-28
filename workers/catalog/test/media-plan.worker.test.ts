import { describe, expect, it } from "vitest";
import { ANITABI_USER_AGENT, parseAnitabiImagePlan } from "@animichi/contract/anitabi-display";
import { flyUrl } from "./media-fixtures";
import { originPullUrl } from "../src/media/image-origin";

/**
 * The URL a point photo is pulled from (`src/media/image-origin.ts`), and the
 * size plan and user agent every pull carries.
 */

describe("public display image pulls", () => {
  it("refuses a full-resolution request that omitted the plan", () => {
    expect(parseAnitabiImagePlan(undefined)).toBeNull();
    expect(parseAnitabiImagePlan(null)).toBeNull();
  });

  it("encodes only the path for each requested plan", () => {
    expect(originPullUrl("https://image.anitabi.cn/p.jpg", "h160")).toBe(flyUrl("/p.jpg"));
    expect(originPullUrl("/2024/p.jpg", "h360")).toBe(flyUrl("/2024/p.jpg", "h360"));
  });

  it.each(["h160", "h360"] as const)("restores the leading slash of a bare screenshot key for %s", (plan) => {
    expect(originPullUrl("screenshot/bridge.jpg", plan)).toBe(flyUrl("/screenshot/bridge.jpg", plan));
  });

  it("uses the same user agent as every other Anitabi request", () => {
    expect(ANITABI_USER_AGENT).toBe("Animichi/1.0 (https://github.com/lifeodyssey/animichi)");
  });
});

describe("the pull URL of a stored image on the image origin", () => {
  it.each([
    "/p.jpg", "https://image.anitabi.cn:443/p.jpg", "https://image.anitabi.cn/p.jpg?v=2",
    "https://image.anitabi.cn/p.jpg?plan=h160", "http://image.anitabi.cn/p.jpg", "https://image.anitabi.cn/p.jpg#scene",
  ])("keeps the canonical asset path of %s without query or fragment", (stored) => {
    expect(originPullUrl(stored, "h360")).toBe(flyUrl("/p.jpg", "h360"));
  });
});

describe("a stored image that names no URL on the image origin", () => {
  it.each([
    { case: "empty segment", stored: "//photos.invalid/p.jpg" },
    { case: "backslash", stored: "/\\photos.invalid/p.jpg" },
    { case: "nested escaping", stored: "/p%252f.jpg" },
    { case: "dot segment", stored: "/../p.jpg" },
    { case: "another host", stored: "https://photos.invalid/p.jpg" },
    { case: "userinfo ahead of another host", stored: "https://image.anitabi.cn@photos.invalid/p.jpg" },
    { case: "userinfo on the image host", stored: "https://ops@image.anitabi.cn/p.jpg" },
    { case: "a host that only begins with the image host", stored: "https://image.anitabi.cn.invalid/p.jpg" },
    { case: "a port on the image host", stored: "https://image.anitabi.cn:8443/p.jpg" },
    { case: "a scheme other than http and https", stored: "ftp://image.anitabi.cn/p.jpg" },
    { case: "an unrelated relative path", stored: "other/bridge.jpg" },
    { case: "a bare traversal", stored: "screenshot/../evil.jpg" },
    { case: "a bare dot segment", stored: "screenshot/./bridge.jpg" },
    { case: "a bare backslash", stored: "screenshot\\bridge.jpg" },
    { case: "a bare query", stored: "screenshot/bridge.jpg?x=1" },
    { case: "a bare fragment", stored: "screenshot/bridge.jpg#scene" },
    { case: "a bare encoded separator", stored: "screenshot/a%2Fbridge.jpg" },
  ])("gives no pull URL for $case: $stored", ({ stored }) => {
    expect(originPullUrl(stored, "h160")).toBeNull();
  });
});
