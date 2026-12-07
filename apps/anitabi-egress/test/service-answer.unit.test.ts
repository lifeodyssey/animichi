/**
 * Whether the deployed service answers. The question is an unsigned request to a
 * real operation: a service that runs and holds its secrets refuses it as `auth`
 * before it spends anything upstream.
 *
 * How the check could fail: it takes any answer for a healthy one, such as
 * `configuration` (a secret is missing) or the proxy's own page; it gives up on
 * the first refused connection while the machine is still starting; or it waits
 * forever.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ATTEMPTS, findingInAnswers, SERVICE_QUESTION } from "../deploy/service-answer.ts";
import { resolveOperation } from "../src/upstream-operations.ts";

function refusedAs(reason: string, status: number): Response {
  return new Response("{}", { status, headers: { "x-egress-refusal": reason } });
}

/** Asks that answer in turn, the last one for good, and count themselves. */
function asksAnswering(...answers: (Response | Error)[]): { ask: () => Promise<Response>; asked: () => number } {
  let asked = 0;
  const ask = (): Promise<Response> => {
    const answer = answers[Math.min(asked, answers.length - 1)];
    asked += 1;
    return answer instanceof Response ? Promise.resolve(answer) : Promise.reject(answer ?? new Error("no answer given"));
  };
  return { ask, asked: () => asked };
}

const noPause = (): Promise<void> => Promise.resolve();

void describe("findingInAnswers", () => {
  void it("is satisfied by an unsigned request refused as `auth`, asking once", async () => {
    const { ask, asked } = asksAnswering(refusedAs("auth", 401));
    assert.equal(await findingInAnswers(ask, noPause), null);
    assert.equal(asked(), 1);
  });

  void it("waits out a machine that is still starting", async () => {
    const { ask } = asksAnswering(new Error("connect ECONNREFUSED"), new Response("", { status: 502 }), refusedAs("auth", 401));
    assert.equal(await findingInAnswers(ask, noPause), null);
  });

  const unhealthy: [string, Response | Error][] = [
    ["a service with a secret missing", refusedAs("configuration", 503)],
    ["a page that is not the service's", new Response("", { status: 401 })],
    ["a success, which an unsigned request must never get", new Response("{}", { status: 200 })],
    ["no answer at all", new Error("connect ETIMEDOUT 192.0.2.10:443")],
  ];
  for (const [what, answer] of unhealthy) {
    void it(`reports ${what} after ${String(ATTEMPTS)} asks`, async () => {
      const { ask, asked } = asksAnswering(answer);
      assert.match(await findingInAnswers(ask, noPause) ?? "", /did not answer/);
      assert.equal(asked(), ATTEMPTS);
    });
  }

  void it("says what it saw last, and names no address", async () => {
    const { ask } = asksAnswering(refusedAs("configuration", 503));
    assert.match(await findingInAnswers(ask, noPause) ?? "", /503 configuration/);
    const silent = asksAnswering(new Error("connect ETIMEDOUT 192.0.2.10:443"));
    assert.doesNotMatch(await findingInAnswers(silent.ask, noPause) ?? "", /192\.0\.2\./);
  });
});

void it("asks for an operation the service serves, so the answer comes after its configuration check", () => {
  assert.notEqual(resolveOperation(new URL(SERVICE_QUESTION).pathname), null);
});
