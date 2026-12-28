/**
 * SUT: the reservation ordering of `IngestBangumi.ingest` — the singleflight
 * claim comes FIRST, and the distinct-work reservation fires at the Anitabi
 * egress boundary: after the Bangumi subject answer, immediately before the
 * points request (`src/ingest/ingest-admission.ts`).
 *
 * A call the negative cache or a live singleflight rejects never reaches an
 * upstream, so it must never burn a distinct-work ledger slot. A winner whose
 * subject fetch fails never reaches the egress either, so it spends nothing.
 * And the winner that IS denied admission at the boundary — or whose
 * reservation throws — hands the claim back unsettled: `pending`, no failure
 * written, no negative cache, so the work stays drainable rather than
 * looking attempted.
 */
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_INGEST_TTL, IngestBangumi, type IngestStore } from "../src/ingest/ingest-bangumi";
import type { JobClaim } from "../src/ingest/jobs";

const CLAIM: JobClaim = { workId: "10380", startedAt: "t1" };

/** A store whose acquire/guard/release the test steers, recording everything. */
function steeringStore(acquire: () => Promise<JobClaim | null>, guard: () => Promise<string>) {
  const calls: string[] = [];
  const store: IngestStore = {
    acquire: () => {
      calls.push("acquire");
      return acquire();
    },
    guard: () => {
      calls.push("guard");
      return guard() as Promise<never>;
    },
    release: (claim) => {
      calls.push(`release:${claim.workId}`);
      return Promise.resolve("recorded");
    },
    markDone: () => {
      calls.push("done");
      return Promise.resolve("recorded");
    },
    markFailed: () => {
      calls.push("failed");
      return Promise.resolve("recorded");
    },
    hasLiveFailure: () => Promise.resolve(false),
    saveRawBangumi: () => Promise.resolve(),
    saveRawAnitabi: () => Promise.resolve(),
  };
  return { store, calls };
}

/** A source that records any fetch — the upstream traffic assertion. */
function recordingSource() {
  const fetches: string[] = [];
  return {
    fetches,
    source: {
      fetchBangumi: (id: string) => {
        fetches.push(id);
        return Promise.resolve({ name: "Work", eps: 12 });
      },
      fetchPoints: () => {
        fetches.push("points");
        return Promise.resolve([{ id: "p", name: "gate", lat: 36.1, lng: 139.6, ep: 1, s: 30 }]);
      },
    },
  };
}

/** A source whose subject fetch rejects immediately, recording both sides. */
function failingSubjectSource() {
  const fetches: string[] = [];
  return {
    fetches,
    source: {
      fetchBangumi: () => {
        fetches.push("subject");
        return Promise.reject(new Error("bangumi 503"));
      },
      fetchPoints: () => {
        fetches.push("points");
        return Promise.resolve([]);
      },
    },
  };
}

function publisher() {
  return { publish: () => Promise.resolve({ pointCount: 1 }) };
}

describe("the reservation ordering", () => {
  it("a negative-cached or in-flight call never touches the distinct-work ledger", async () => {
    // The claim is rejected up front — yesterday's refusal TTL, a live
    // singleflight holder, either way there will be NO upstream request —
    // so the reservation must never even run.
    const { store, calls } = steeringStore(() => Promise.resolve(null), () => Promise.resolve("in_progress"));
    const reserveWork = vi.fn().mockResolvedValue("admitted");
    const { source, fetches } = recordingSource();
    const ingest = new IngestBangumi(source, store, publisher(), DEFAULT_INGEST_TTL);

    await expect(ingest.ingest("10380", { reserveWork })).resolves.toEqual({ status: "in_progress" });
    expect(reserveWork).not.toHaveBeenCalled();
    expect(fetches).toEqual([]);
    expect(calls).toEqual(["acquire", "guard"]);
  });

  it("a denied admission at the Anitabi boundary releases the claim after the subject fetch, sending no egress request", async () => {
    const { store, calls } = steeringStore(() => Promise.resolve(CLAIM), () => Promise.resolve("ready"));
    const reserveWork = vi.fn().mockResolvedValue("denied");
    const { source, fetches } = recordingSource();
    const ingest = new IngestBangumi(source, store, publisher(), DEFAULT_INGEST_TTL);

    await expect(ingest.ingest("10380", { reserveWork })).resolves.toEqual({ status: "in_progress" });
    // The subject was fetched — it costs the ledger nothing — but the
    // points request never left: a denied work produces zero egress traffic.
    expect(fetches).toEqual(["10380"]);
    // acquire -> release, in that order, and nothing settles the row.
    expect(calls).toEqual(["acquire", "release:10380"]);
  });

  it("a subject fetch failure consumes zero distinct-work slots — the reservation never runs", async () => {
    const { store, calls } = steeringStore(() => Promise.resolve(CLAIM), () => Promise.resolve("ready"));
    const reserveWork = vi.fn().mockResolvedValue("admitted");
    const { source, fetches } = failingSubjectSource();
    const ingest = new IngestBangumi(source, store, publisher(), DEFAULT_INGEST_TTL);

    const result = await ingest.ingest("10380", { reserveWork });
    // The failure parks exactly as before — but no slot was spent finding out.
    expect(result.status).toBe("failed");
    expect(reserveWork).not.toHaveBeenCalled();
    expect(fetches).toEqual(["subject"]);
    expect(calls).not.toContain("release:10380");
  });

  it("a throwing reservation at the boundary releases the claim too, then propagates", async () => {
    const { store, calls } = steeringStore(() => Promise.resolve(CLAIM), () => Promise.resolve("ready"));
    const failure = new Error("ledger unreachable");
    const reserveWork = vi.fn().mockRejectedValue(failure);
    const { source, fetches } = recordingSource();
    const ingest = new IngestBangumi(source, store, publisher(), DEFAULT_INGEST_TTL);

    await expect(ingest.ingest("10380", { reserveWork })).rejects.toBe(failure);
    expect(fetches).toEqual(["10380"]);
    expect(calls).toEqual(["acquire", "release:10380"]);
  });

  it("an admitted winner runs the pipeline and never releases", async () => {
    const { store, calls } = steeringStore(() => Promise.resolve(CLAIM), () => Promise.resolve("ready"));
    const reserveWork = vi.fn().mockResolvedValue("admitted");
    const { source } = recordingSource();
    const ingest = new IngestBangumi(source, store, publisher(), DEFAULT_INGEST_TTL);

    await expect(ingest.ingest("10380", { reserveWork })).resolves.toMatchObject({ status: "ingested" });
    expect(calls).toEqual(["acquire", "done"]);
  });
});
