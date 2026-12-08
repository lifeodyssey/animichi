/** Run by the deploy workflow after `flyctl deploy`: fail when the deployed service does not answer. */
import { setTimeout } from "node:timers/promises";
import { reportFindings } from "./report-findings.ts";
import { findingInAnswers, SERVICE_QUESTION } from "./service-answer.ts";

const ASK_TIMEOUT_MS = 10_000;
const PAUSE_MS = 6_000;

const ask = (): Promise<Response> => fetch(SERVICE_QUESTION, { redirect: "error", signal: AbortSignal.timeout(ASK_TIMEOUT_MS) });
const finding = await findingInAnswers(ask, () => setTimeout(PAUSE_MS));
reportFindings(finding === null ? [] : [finding]);
