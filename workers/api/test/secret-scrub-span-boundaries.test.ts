import assert from "node:assert/strict";
import { test } from "node:test";
import { KeyLiterals } from "../src/agent/egress/key-literals.ts";
import { SecretScrub } from "../src/agent/egress/secret-scrub.ts";

const REDACTED = "[redacted]";

function assertBothRedactors(input: string, expected: string): void {
  assert.equal(new SecretScrub([]).text(input), expected);
  assert.equal(KeyLiterals.NONE.failClosedText(input), expected);
}

void test("overlapping literal and shape spans redact once without leaking suffix", () => {
  const key = "sk-abcdefgh/suffix-secret";
  assert.equal(new SecretScrub([key]).text(`prefix ${key} suffix`), `prefix ${REDACTED} suffix`);
  assert.equal(new KeyLiterals([key]).failClosedText(key), REDACTED);
  assert.equal(new SecretScrub(["e"]).text("sk-abcdefgh"), REDACTED);
  assert.equal(new SecretScrub(["e"]).text("Bearer e"), `Bearer ${REDACTED}`);
  assert.equal(new KeyLiterals(["e"]).failClosedText("Bearer e"), `Bearer ${REDACTED}`);
});

void test("Cookie headers redact escaped JSON quotes and keep ordinary lines", () => {
  const cookie = JSON.stringify({ header: 'Cookie: session="demo"; auth=opaque-auth' });
  const setCookie = JSON.stringify({ header: 'Set-Cookie: session="demo"; auth=opaque-auth; HttpOnly' });
  const headers = "Cookie: session=one; auth=two\r\nSet-Cookie: session=three; HttpOnly";
  assertBothRedactors(cookie, '{"header":"Cookie: [redacted]"}');
  assertBothRedactors(setCookie, '{"header":"Set-Cookie: [redacted]"}');
  assertBothRedactors(headers, "Cookie: [redacted]\r\nSet-Cookie: [redacted]");
  assert.deepEqual(JSON.parse(new SecretScrub([]).text(cookie)), { header: "Cookie: [redacted]" });
  assert.equal(new SecretScrub([]).text(cookie).includes("opaque-auth"), false);
});

void test("empty assignment before a JSON closing quote stays intact", () => {
  const source = '{"command":"export PASSWORD=","shell":"bash"}';
  assertBothRedactors(source, source);
  assert.deepEqual(JSON.parse(new SecretScrub([]).text(source)), { command: "export PASSWORD=", shell: "bash" });
  assertBothRedactors('{"api_key":"secret,part2"}', '{"api_key":"[redacted]"}');
});
