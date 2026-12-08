import test from "node:test";
import assert from "node:assert/strict";
import { partialClosureAnswer, searchesClosureAnswer } from "@animichi/agent/tools";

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

const spot = (id: string) => ({ id, name: id, bangumi_id: "123", screenshot_url: "", latitude: 35, longitude: 139 });
const closing = (locale: string, searches: { rows: ReturnType<typeof spot>[]; partial: boolean }[]) => searchesClosureAnswer(locale, searches).message ?? "";

void test("a mix of syncing and complete works says so in the visitor's language", () => {
  const mixed = [{ rows: [spot("a")], partial: true }, { rows: [spot("b")], partial: false }];
  assert.match(closing("en", mixed), /spots found so far.*some of these works are still syncing/i);
  assert.match(closing("ja", mixed), /まだ同期中の作品がある/);
  assert.equal(closing("zh", mixed), "这是目前找到的地点。其中有作品还在同步，暂时排不了路线，请稍后再试。");
});

void test("works that are all still syncing keep the plain syncing sentence and all their spots", () => {
  const answer = searchesClosureAnswer("en", [{ rows: [spot("a")], partial: true }, { rows: [spot("b")], partial: true }]);
  assert.equal(answer.message, partialClosureAnswer("en", [spot("a")]).message);
  assert.deepEqual(answer.data, partialClosureAnswer("en", [spot("a"), spot("b")]).data);
});

void test("a mix of works without a single spot asks the visitor to come back later", () => {
  assert.equal(closing("en", [{ rows: [], partial: true }, { rows: [], partial: false }]), partialClosureAnswer("en", []).message);
});
