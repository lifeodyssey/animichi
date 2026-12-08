import { RunFailureReason } from "@animichi/contract/session-history-contract";
import type { AdmissionDatabase } from "../admission/types.ts";

/** The recorded reason, when the published vocabulary has a word for it; every other reason stays internal. */
export function publicFailureReason(rejectionReason: string | null | undefined): RunFailureReason | undefined {
  return RunFailureReason.safeParse(rejectionReason).data;
}

/** What a failed run's own result says of it. Only a result is an ending, so every other status has no word: the page
 * sends a question again when it reads one. */
export function nativeFailureReason(status: string): RunFailureReason | undefined {
  if (status === "aborted") return "cancelled";
  return status === "failed" ? "internal_error" : undefined;
}

/** Why the business record says this operation ended; the record commits before the cancellation that ends the run. */
export async function admittedFailureReason(db: AdmissionDatabase, operationId: string): Promise<RunFailureReason | undefined> {
  const row = await db.orm.public.AgentAdmission.where({ operationId }).first();
  return publicFailureReason(row?.rejectionReason);
}
