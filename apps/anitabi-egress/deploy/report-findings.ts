/** Show each finding on the workflow run, and fail the process when there is one. */
export function reportFindings(findings: readonly string[]): void {
  for (const finding of findings) console.log(`::error::${finding}`);
  if (findings.length > 0) process.exitCode = 1;
}
