import { RunFailureReason } from "@animichi/contract/session-history-contract";
import type { AdmissionDatabase } from "../admission/types.ts";

/** The recorded reason, when the published vocabulary has a word for it; every other reason stays internal. */
export function publicFailureReason(rejectionReason: string | null | undefined): RunFailureReason | undefined {
  return RunFailureReason.safeParse(rejectionReason).data;
}

/** Why the business record says this operation ended; the record commits before the cancellation that ends the run. */
export async function admittedFailureReason(db: AdmissionDatabase, operationId: string): Promise<RunFailureReason | undefined> {
  const row = await db.orm.public.AgentAdmission.where({ operationId }).first();
  return publicFailureReason(row?.rejectionReason);
}
