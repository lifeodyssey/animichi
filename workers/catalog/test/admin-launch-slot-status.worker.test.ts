import { describe, expect, it } from "vitest";
import { executed, fixture } from "./admin-launch-slot-fixture";

describe("launch-slot redacted response", () => {
  it.each([
    ["already_claimed", 200], ["nothing_missing", 200], ["publish_already_active", 200],
    ["manual_not_production", 403], ["manual_not_launch_mode", 403],
    ["attempt_not_next", 409], ["prior_attempt_running", 409], ["already_complete", 409],
    ["prior_batch_incomplete", 409], ["no_final_run", 409], ["utc_day_mismatch", 422], ["attempt_invalid", 422],
    ["manual_attempt_limit", 429], ["daily_attempt_budget_insufficient", 429], ["work_failures", 502],
    ["egress_ceiling", 502], ["egress_refused", 502], ["daily_attempt_budget", 502],
    ["distinct_admission_denied", 502], ["deadline", 502], ["publish_invalid", 500],
    ["unexpected_error", 500], ["no_snapshot_store", 503],
  ] as const)("maps %s before any apparent success", async (reason, status) => {
    const f = fixture();
    f.run.mockResolvedValue({ ...executed, reason, outcome: "publish_only", activated: false });
    const res = await f.post();
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ reason });
    expect(f.dispose).toHaveBeenCalledOnce();
  });

  it.each([
    [{ claimed: false, outcome: "publish_only", activated: true }, 200],
    [{ claimed: false, outcome: "publish_only", activated: false }, 500],
    [{ claimed: false }, 500], [{ failed: 1 }, 500],
  ] as const)("requires evidence of success %j", async (fields, status) => {
    const f = fixture();
    f.run.mockResolvedValue({ ...executed, ...fields });
    expect((await f.post()).status).toBe(status);
  });

  it("returns only safe summary fields", async () => {
    const f = fixture();
    f.run.mockResolvedValue({ ...executed, runId: "https://private", failedWorks: [
      { bangumiId: "title", reasonCode: "work_failures", stage: "quality" },
    ] });
    const res = await f.post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ attempted: 7, failed: 0, ingested: 7, reason: null, activated: false });
  });
});
