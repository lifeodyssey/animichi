import test from "node:test";
import assert from "node:assert/strict";
import { partialClosureAnswer } from "@animichi/agent";

void test("the partial closure sentence follows the visitor's language with an English fallback", () => {
  const en = partialClosureAnswer("en", []);
  if (en.intent !== "general_qa") throw new Error("expected a prose closure");
  assert.match(en.message ?? "", /try again later/i);
  assert.equal(partialClosureAnswer("ko", []).message, en.message);
  assert.match(partialClosureAnswer("ja", []).message ?? "", /もう一度お試しください/);
  assert.match(partialClosureAnswer("zh", []).message ?? "", /请稍后再来/);
});

void test("the closure carries the spots found so far as search results", () => {
  const answer = partialClosureAnswer("zh", [{ id: "point-1", name: "Station", bangumi_id: "123", screenshot_url: "", latitude: 35, longitude: 139 }]);
  if (answer.intent !== "search_bangumi") throw new Error("expected a search closure");
  assert.match(answer.message ?? "", /仍在同步中/);
  assert.equal(answer.data?.results?.row_count, 1);
});
