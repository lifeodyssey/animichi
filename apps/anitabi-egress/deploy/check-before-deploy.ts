/**
 * Run by the deploy workflow before `flyctl deploy`: fail on anything that must be
 * put right first. When nothing is, record the image the app runs now, empty on
 * a first deploy, as the one to return to.
 */
import { appendFileSync } from "node:fs";
import { EXPECTED_ADDRESS_VAR, findingsBeforeDeploy } from "./deploy-findings.ts";
import { readFlyApp } from "./fly-app.ts";
import { reportFindings } from "./report-findings.ts";

const app = readFlyApp();
const allowBusyWindow = process.env.ALLOW_DEPLOY_DURING_BUSY_WINDOW === "true";
const findings = findingsBeforeDeploy(app, process.env[EXPECTED_ADDRESS_VAR], new Date(), { allowBusyWindow });
reportFindings(findings);

const stepOutput = process.env.GITHUB_OUTPUT;
if (findings.length === 0 && stepOutput !== undefined) {
  appendFileSync(stepOutput, `previous_image=${app.machines[0]?.image ?? ""}\n`);
}
