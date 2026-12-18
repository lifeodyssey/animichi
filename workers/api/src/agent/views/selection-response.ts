import type { SelectionOutcome } from "../selection/native-selection.ts";
import { modelAdmissionResponse } from "../../gateway/native-admission-response.ts";
import { selectionStream } from "./selection-stream.ts";

/** A committed native custom entry supplies the deterministic result and server origin. */
export function selectionResponse(outcome: SelectionOutcome, sessionId: string): Response {
  if (outcome.kind === "rejected") return Response.json({ error: { code: "selection_refused" } }, { status: 409 });
  if (outcome.kind !== "settled") return modelAdmissionResponse({ kind: outcome.kind === "pending" ? "blocked" : outcome.kind, operationId: null }, sessionId);
  return selectionStream(outcome.entryId, outcome.result, sessionId);
}
