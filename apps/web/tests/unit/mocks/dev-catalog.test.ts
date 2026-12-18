import { describe, expect, it } from "vitest";
import { catalogMockResponse } from "../../../src/mocks/dev-catalog";

describe("dev mock catalog middleware responses", () => {
  it("serves popular series and overviews", () => {
    const popular = catalogMockResponse("/catalog/public/popular");
    expect(popular?.status).toBe(200);
    expect(popular?.body).toContain("響け！ユーフォニアム");
    const overview = catalogMockResponse("/catalog/public/anime-overview/1001");
    expect(overview?.status).toBe(200);
    expect(overview?.body).toContain("飛騨");
    expect(catalogMockResponse("/catalog/public/anime-overview/missing")?.status).toBe(404);
    expect(catalogMockResponse("/healthz")).toBeUndefined();
  });

  it("returns 400 instead of throwing on malformed percent-encoding", () => {
    const malformed = catalogMockResponse("/catalog/public/anime-overview/%E0%A4%A");
    expect(malformed).toMatchObject({ status: 400 });
    expect(JSON.parse(String(malformed?.body))).toMatchObject({ code: "BAD_REQUEST", status: 400 });
  });
});
