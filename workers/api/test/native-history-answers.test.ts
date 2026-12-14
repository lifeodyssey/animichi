import assert from "node:assert/strict";
import test from "node:test";
import { selectionEntryData } from "@animichi/agent/selection-entry";
import type { Entry, MessageEntry } from "@earendil-works/pi-agent-core/harness/session";
import { SecretScrub } from "../src/agent/egress/secret-scrub.ts";
import { historyAnswers } from "../src/agent/views/history-record.ts";

function toolResult(id: string, seq: number, toolName: string, details: Extract<MessageEntry["message"], { role: "toolResult" }>["details"]): MessageEntry {
  return { id, parentId: null, seq, timestamp: 0, type: "message", message: {
    role: "toolResult", toolName, toolCallId: id, isError: false, timestamp: 0, content: [], details,
  } };
}

void test("the record exposes a run's latest tool answer by operation without a transcript page", () => {
  const old = toolResult("old-answer", 1, "respond", { intent: "general_qa", message: "First answer" });
  const closure = { intent: "partial", status: "partial", message: "Some results", data: {},
    ui: { component: "route" }, generated_title: "Uji", debug: { diagnostic: "internal" } };
  const latest = toolResult("closing-answer", 2, "search_bangumi", { closure });
  const other = toolResult("other-answer", 3, "respond", { intent: "greet_user", message: "Hello" });
  const runs = new Map([[old.id, "run-1"], [latest.id, "run-1"], [other.id, "run-2"]]);
  const answers = historyAnswers([old, latest, other], runs, new SecretScrub());
  assert.deepEqual([...answers.keys()], [latest, other]);
  assert.deepEqual([...answers.values()].find((answer) => answer.operation_id === "run-1"), {
    role: "assistant", operation_id: "run-1", content: "Some results", created_at: "1970-01-01T00:00:00.000Z",
    response_data: { intent: "partial", status: "partial", message: "Some results", data: {},
      ui: { component: "route" }, generated_title: "Uji", success: true },
  });
});

void test("selection answers use the same structured projection", () => {
  const selection: Entry = { id: "selection", parentId: null, seq: 1, timestamp: 0, type: "custom", customType: "animichi.selection",
    data: selectionEntryData("selection-request", {
      request: { of: "points", pointIds: [], origin: null, locale: "en" }, step: "plan_selected", status: "empty",
      clarificationId: null, rows: [], omitted: [], currentAnime: null,
      response: { intent: "plan_selected", status: "empty", message: "No points", data: {} },
    }),
  };
  const answers = historyAnswers([selection], new Map(), new SecretScrub());
  assert.deepEqual(answers.get(selection)?.response_data, { intent: "plan_selected", status: "empty", message: "No points", data: {}, success: true });
});
