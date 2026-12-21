/**
 * SUT: `ItinerarySession` planning and screenshot-recognition turn verbs
 * (B2). Behavioral contracts: `planPoints` applies the returned draft into
 * the Session state and surfaces failures in `view.error`;
 * `recognizeScreenshots` validates non-empty images and the 5 MiB cap
 * before any network traffic, feeds candidates into state, and never
 * floats an unhandled rejection.
 */

import { describe, expect, it, vi } from "vitest";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { V4RuntimePorts } from "../../../src/platform/ports";
import { DRAFT, SEED, makeRuntime } from "./fixtures";

const USER = { details: { source: "user" as const } };

function png(size = 4): File {
  return new File([new Uint8Array(size)], "scene.png", { type: "image/png" });
}

function unseeded() {
  const { ports, workbench } = makeRuntime({ draft: DRAFT });
  const session = createItinerarySession({ sessionId: "s-turn", ports, deviceId: "dev-t" });
  return { session, ports, workbench };
}

describe("planPoints", () => {
  it("plans the guest itinerary and applies the draft into the Session state", async () => {
    const { session, workbench } = unseeded();
    const planSpy = vi.spyOn(workbench, "planGuestItinerary");
    const result = await session.planPoints(["point-a", "point-b"], USER);
    expect(result).toMatchObject({ type: "accepted" });
    expect(planSpy).toHaveBeenCalledExactlyOnceWith({ pointIds: ["point-a", "point-b"] });
    expect(session.snapshot().stage).toBe("settled");
    expect(session.snapshot().clusters.length).toBeGreaterThan(0);
    expect(session.snapshot().turnActive).toBe(false);
    session.dispose();
  });

  it("surfaces planning failures in view.error and returns a rejection", async () => {
    const { ports } = makeRuntime({ draft: DRAFT });
    const failing = Object.create(ports.workbench, {
      planGuestItinerary: { value: () => Promise.reject(new Error("no upstream")) },
    }) as V4RuntimePorts["workbench"];
    const session = createItinerarySession({ sessionId: "s-plan", ports: { ...ports, workbench: failing }, deviceId: "dev-p" });
    const result = await session.planPoints(["point-a"], USER);
    expect(result).toMatchObject({ type: "rejected" });
    expect(session.snapshot().error).toBe("upstream_unavailable");
    expect(session.snapshot().clusters).toEqual([]);
    expect(session.snapshot().turnActive).toBe(false);
    session.dispose();
  });

  it("rejects an empty point list without network traffic", async () => {
    const { session, workbench } = unseeded();
    const planSpy = vi.spyOn(workbench, "planGuestItinerary");
    expect(await session.planPoints([], USER)).toMatchObject({ type: "rejected", reason: "points_required" });
    expect(planSpy).not.toHaveBeenCalled();
    session.dispose();
  });
});

const CANDIDATE_POINT = { id: "cand-1", name: "宇治橋", bangumi_id: "eupho", screenshot_url: "u.jpg", latitude: 34.9, longitude: 135.8 };

function recognitionRuntime() {
  const recognition = {
    candidates: [{ point: CANDIDATE_POINT, confidence: 0.87 }],
    clarification: "宇治橋で合っていますか？",
  };
  const { ports, workbench } = makeRuntime({ draft: DRAFT, recognition });
  return { ports, workbench };
}

describe("recognizeScreenshots acceptance", () => {
  it("feeds real candidates AND the clarification into the Session state", async () => {
    const { ports } = recognitionRuntime();
    const session = createItinerarySession({ sessionId: "s-rec-ok", ports, deviceId: "dev-ok" });
    const result = await session.recognizeScreenshots([png()], USER);
    expect(result).toMatchObject({ type: "accepted" });
    expect(session.snapshot().turnActive).toBe(false);
    const candidates = session.snapshot().recognizedCandidates ?? [];
    expect(candidates.length).toBe(1);
    expect(candidates[0]?.point.name).toBe("宇治橋");
    expect(candidates[0]?.confidence).toBeCloseTo(0.87);
    expect(session.snapshot().recognitionClarification).toBe("宇治橋で合っていますか？");
    session.dispose();
  });

});

describe("recognizeScreenshots validation and failure posture", () => {
  it("rejects oversized screenshots before any network traffic", async () => {
    const { session, workbench } = unseeded();
    const recognizeSpy = vi.spyOn(workbench, "recognizeScreenshots");
    const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], "huge.png", { type: "image/png" });
    expect(await session.recognizeScreenshots([big], USER)).toMatchObject({ type: "rejected", reason: "file_too_large" });
    expect(recognizeSpy).not.toHaveBeenCalled();
    /* The validation refusal is visible: the structured error commits into
     * the view so the guidance strip can name the cause. */
    expect(session.snapshot().error).toBe("file_too_large");
    session.dispose();
  });

  it("rejects non-image payloads and empty picks", async () => {
    const { session, workbench } = unseeded();
    const recognizeSpy = vi.spyOn(workbench, "recognizeScreenshots");
    const text = new File(["hello"], "notes.txt", { type: "text/plain" });
    expect(await session.recognizeScreenshots([text], USER)).toMatchObject({ type: "rejected", reason: "unsupported_file" });
    expect(session.snapshot().error).toBe("unsupported_file");
    expect(await session.recognizeScreenshots([], USER)).toMatchObject({ type: "rejected", reason: "files_required" });
    expect(recognizeSpy).not.toHaveBeenCalled();
    expect(session.snapshot().error).toBe("files_required");
    session.dispose();
  });

  it("surfaces network failures in view.error", async () => {
    const { ports } = makeRuntime({ draft: DRAFT });
    const failing = Object.create(ports.workbench, {
      recognizeScreenshots: { value: () => Promise.reject(new Error("offline")) },
    }) as V4RuntimePorts["workbench"];
    const session = createItinerarySession({ sessionId: "s-rec", ports: { ...ports, workbench: failing }, deviceId: "dev-r" });
    expect(await session.recognizeScreenshots([png()], USER)).toMatchObject({ type: "rejected" });
    expect(session.snapshot().error).toBe("upstream_unavailable");
    session.dispose();
  });

  it("rejects concurrent turns instead of corrupting state", async () => {
    const { ports } = makeRuntime({ draft: DRAFT });
    let release: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const slow = Object.create(ports.workbench, {
      recognizeScreenshots: { value: async () => { await pending; return { candidates: [] }; } },
    }) as V4RuntimePorts["workbench"];
    const session = createItinerarySession({ sessionId: "s-race", ports: { ...ports, workbench: slow }, deviceId: "dev-x" });
    const first = session.recognizeScreenshots([png()], USER);
    expect(await session.sendMessage("meanwhile", USER)).toMatchObject({ type: "rejected", reason: "turn_in_flight" });
    release?.();
    await first;
    session.dispose();
  });
});

describe("late resolution after dispose", () => {
  it("a deliverPlan settling after dispose commits nothing and writes no draft", async () => {
    const { ports, guestStore } = makeRuntime({ draft: DRAFT });
    let release: ((draft: unknown) => void) | undefined;
    const pending = new Promise((resolve) => { release = resolve; });
    const slow = Object.create(ports.workbench, {
      planGuestItinerary: { value: () => pending },
    }) as V4RuntimePorts["workbench"];
    const writeSpy = vi.spyOn(guestStore, "writeDraft");
    writeSpy.mockClear();
    const session = createItinerarySession({ sessionId: "s-late", ports: { ...ports, workbench: slow }, deviceId: "dev-late" });
    const turn = session.planPoints(["point-a"], USER);
    expect(session.snapshot().turnActive).toBe(true);
    session.dispose();
    const revisionAtDispose = session.snapshot().revision;
    if (release === undefined) throw new Error("plan never started");
    release(DRAFT);
    await turn;
    const after = session.snapshot();
    expect(after.revision).toBe(revisionAtDispose);
    expect(after.clusters).toEqual([]);
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("a deliverRecognition settling after dispose commits nothing", async () => {
    const { ports } = makeRuntime({ draft: DRAFT });
    let release: ((result: unknown) => void) | undefined;
    const pending = new Promise((resolve) => { release = resolve; });
    const slow = Object.create(ports.workbench, {
      recognizeScreenshots: { value: () => pending },
    }) as V4RuntimePorts["workbench"];
    const session = createItinerarySession({ sessionId: "s-late-rec", ports: { ...ports, workbench: slow }, deviceId: "dev-lr" });
    const turn = session.recognizeScreenshots([png()], USER);
    session.dispose();
    const revisionAtDispose = session.snapshot().revision;
    if (release === undefined) throw new Error("recognize never started");
    release({ candidates: [{ point: CANDIDATE_POINT, confidence: 0.9 }], clarification: "late" });
    await turn;
    const after = session.snapshot();
    expect(after.revision).toBe(revisionAtDispose);
    expect(after.recognizedCandidates ?? []).toEqual([]);
  });
});

describe("seeded sessions keep their curation posture", () => {
  it("a seeded session starts curating and accepts commands", () => {
    const { ports } = makeRuntime({ draft: DRAFT });
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
    expect(session.snapshot().stage).toBe("curating");
    expect(session.act({ type: "dismiss_error" }, USER)).toMatchObject({ type: "accepted" });
    session.dispose();
  });

  it("an unknown command type is rejected fail-closed, never silently dismissed", () => {
    const { ports } = makeRuntime({ draft: DRAFT });
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
    const result = session.act({ type: "teleport" } as never, USER);
    expect(result).toMatchObject({ type: "rejected", reason: "unknown_command" });
    session.dispose();
  });
});
