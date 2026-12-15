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

function assertCrossKeys(keys: readonly string[]): void {
  assert.equal(new SecretScrub(keys).text("+ABCD!"), "+[redacted]!");
  assert.equal(new KeyLiterals([...keys]).failClosedText("+ABCD!"), "+[redacted]!");
  assert.equal(new KeyLiterals([...keys]).text("+ABCD!"), "+[redacted]!");
}

void test("overlapping literal keys redact once in either order", () => {
  assertCrossKeys(["ABC", "BCD"]);
  assertCrossKeys(["BCD", "ABC"]);
});

void test("cookie headers stop at their outer container instead of swallowing the line", () => {
  assertBothRedactors('Cookie: session="demo"; auth=opaque-auth', "Cookie: [redacted]");
  assertBothRedactors("curl -H 'Cookie: session=demo' https://example.com/", "curl -H 'Cookie: [redacted]' https://example.com/");
  const json = JSON.stringify({ header: 'Cookie: session="demo"; auth=opaque-auth' });
  assertBothRedactors(json, '{"header":"Cookie: [redacted]"}');
  assert.deepEqual(JSON.parse(new SecretScrub([]).text(json)), { header: "Cookie: [redacted]" });
});

void test("bare cookie lines and header delimiters stop at line breaks", () => {
  assertBothRedactors("Cookie: session=demo\r\nAccept: application/json", "Cookie: [redacted]\r\nAccept: application/json");
  assertBothRedactors("Cookie: session=demo; token=\nAccept: application/json", "Cookie: [redacted]\nAccept: application/json");
  const authorization = "Authorization\n: opaque-secret";
  assertBothRedactors(authorization, authorization);
});

void test("escaped quoted assignments in JSON redact only the inner value", () => {
  const source = JSON.stringify({ command: 'export PASSWORD="correct horse battery staple"' });
  assertBothRedactors(source, '{"command":"export PASSWORD=\\"[redacted]\\""}');
  assert.deepEqual(JSON.parse(new SecretScrub([]).text(source)), { command: 'export PASSWORD="[redacted]"' });
});

void test("empty escaped and plain JSON assignments stay intact", () => {
  const escaped = '{"command":"export PASSWORD=\\"\\"","shell":"bash"}';
  const plain = '{"command":"export PASSWORD=","shell":"bash"}';
  assertBothRedactors(escaped, escaped);
  assertBothRedactors(plain, plain);
  assert.deepEqual(JSON.parse(new SecretScrub([]).text(escaped)), { command: 'export PASSWORD=""', shell: "bash" });
});

void test("literal keys crossing an existing redaction marker still redact", () => {
  const key = "prefix[redacted]suffix";
  assert.equal(new KeyLiterals([key]).text(key), REDACTED);
  assert.equal(new KeyLiterals([key]).failClosedText(key), REDACTED);
  assert.equal(new KeyLiterals(["e", "k"]).text("[redacted]"), "[redacted]");
  assert.equal(new KeyLiterals(["e", "k"]).failClosedText("[redacted]"), "[redacted]");
});

void test("cookie header stops at a quote opened earlier on the line", () => {
  const json = '{"message":"Received Cookie: session=demo","status":200}';
  const expected = '{"message":"Received Cookie: [redacted]","status":200}';
  assertBothRedactors(json, expected);
  const parsed = JSON.parse(new SecretScrub([]).text(json)) as { status: number };
  assert.equal(parsed.status, 200);
  const curl = "curl -H 'prefix Cookie: session=demo' https://example.com/";
  assertBothRedactors(curl, "curl -H 'prefix Cookie: [redacted]' https://example.com/");
});

void test("escaped quoted assignment stops at the first closing quote", () => {
  const source = JSON.stringify({ note: 'Password="demo" for "Kyoto Museum"' });
  assertBothRedactors(source, '{"note":"Password=\\"[redacted]\\" for \\"Kyoto Museum\\""}');
  assert.deepEqual(JSON.parse(new SecretScrub([]).text(source)), { note: 'Password="[redacted]" for "Kyoto Museum"' });
});

void test("double-escaped quote inside an escaped quoted assignment is skipped", () => {
  const source = JSON.stringify({ note: 'Password="hello\\"world" rest' });
  const expected = JSON.stringify({ note: 'Password="[redacted]" rest' });
  assertBothRedactors(source, expected);
  assert.deepEqual(JSON.parse(new SecretScrub([]).text(source)), { note: 'Password="[redacted]" rest' });
});

void test("word-internal apostrophe does not open a container across lines", () => {
  const crlf = "Here's the Cookie: theme=light\r\nNext stop: Kyoto Museum";
  const lf = "Here's the Cookie: theme=light\nNext stop: Kyoto Museum";
  assertBothRedactors(crlf, "Here's the Cookie: [redacted]\r\nNext stop: Kyoto Museum");
  assertBothRedactors(lf, "Here's the Cookie: [redacted]\nNext stop: Kyoto Museum");
});

void test("Authorization Digest redacts the complete parameterized value", () => {
  const digest = 'Authorization: Digest username="alice", nonce="opaque", response="sensitive-response"';
  assert.equal(new SecretScrub([]).text(digest), "Authorization: [redacted]");
  assert.equal(KeyLiterals.NONE.failClosedText(digest), "Authorization: [redacted]");
  assert.equal(KeyLiterals.NONE.storedText(digest), "Authorization: [redacted]");
});

void test("Authorization parameter schemes keep URL and line boundaries", () => {
  const oauth = 'Authorization: OAuth realm="https://example.com", oauth_consumer_key="key", oauth_signature="sig"';
  const aws = 'Authorization: AWS4-HMAC-SHA256 Credential=AKIA/2026/us-east-1/s3/aws4_request, SignedHeaders=host, Signature=sig';
  const curl = `curl -H 'Authorization: Digest username="alice", response="secret"' https://example.com/`;
  assertBothRedactors(oauth, "Authorization: [redacted]");
  assertBothRedactors(aws, "Authorization: [redacted]");
  assertBothRedactors(curl, "curl -H 'Authorization: [redacted]' https://example.com/");
});

void test("JSON Authorization Digest keeps valid JSON and sibling fields", () => {
  const json = JSON.stringify({ header: 'Authorization: Digest username="alice", response="secret"' });
  assertBothRedactors(json, '{"header":"Authorization: [redacted]"}');
  assert.deepEqual(JSON.parse(new SecretScrub([]).text(json)), { header: "Authorization: [redacted]" });
});
