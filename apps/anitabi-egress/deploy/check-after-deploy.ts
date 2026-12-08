/**
 * Run by the deploy workflow after `flyctl deploy`, and by an operator at any time:
 * fail when the egress address changed or the app does not run one machine. It
 * only reads.
 */
import { EXPECTED_ADDRESS_VAR, findingsAfterDeploy } from "./deploy-findings.ts";
import { readFlyApp } from "./fly-app.ts";
import { reportFindings } from "./report-findings.ts";

reportFindings(findingsAfterDeploy(readFlyApp(), process.env[EXPECTED_ADDRESS_VAR]));
