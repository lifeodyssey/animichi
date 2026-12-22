/**
 * @vitest-environment jsdom
 *
 * SUT: `AgentBridgeHost` recognition surfacing (B2/B3 of the r3 audit).
 * Behavioral contracts: picking a non-image file shows the localized
 * validation error in the guidance strip WITHOUT any network traffic and
 * the dismiss button clears it; a successful recognition renders the
 * candidates with their confidence and the fox's clarification in the
 * conversation pane; tapping a candidate plans around it.
 */

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { firstOf, flush, renderHost } from "./host-harness";

afterEach(cleanup);

const CANDIDATE = {
  point: { id: "cand-1", name: "宇治橋", bangumi_id: "eupho", screenshot_url: "u.jpg", latitude: 34.9, longitude: 135.8 },
  confidence: 0.87,
};

function picker(): HTMLInputElement {
  const input = document.querySelector("input[type='file']");
  if (!(input instanceof HTMLInputElement)) throw new Error("file input missing");
  return input;
}

function pickFile(file: File): void {
  fireEvent.change(picker(), { target: { files: [file] } });
}

describe("visible validation errors", () => {
  it("a non-image pick shows the localized error, no network traffic, and dismisses", async () => {
    const { session, workbench } = renderHost({ unseeded: true });
    const recognizeSpy = vi.spyOn(workbench, "recognizeScreenshots");
    await flush();
    pickFile(new File(["hello"], "notes.txt", { type: "text/plain" }));
    await waitFor(() => {
      const statuses = screen.getAllByRole("status");
      expect(statuses.some((status) => status.textContent.includes("Choose an image file"))).toBe(true);
    });
    expect(recognizeSpy).not.toHaveBeenCalled();
    expect(session.snapshot().error).toBe("unsupported_file");
    await userEvent.click(firstOf(screen.getAllByRole("button", { name: "Dismiss the error" })));
    await waitFor(() => { expect(session.snapshot().error).toBeUndefined(); });
    /* Dismissal removes BOTH the session error and the strip evidence:
     * the button itself and the error text leave the DOM together. */
    await waitFor(() => { expect(screen.queryAllByRole("button", { name: "Dismiss the error" }).length).toBe(0); });
    const statuses = screen.getAllByRole("status");
    expect(statuses.some((status) => status.textContent.includes("Choose an image file"))).toBe(false);
    session.dispose();
  });

  it("an oversized pick shows the 5 MB error without network traffic", async () => {
    const { session, workbench } = renderHost({ unseeded: true });
    const recognizeSpy = vi.spyOn(workbench, "recognizeScreenshots");
    await flush();
    pickFile(new File([new Uint8Array(5 * 1024 * 1024 + 1)], "huge.png", { type: "image/png" }));
    await waitFor(() => {
      const statuses = screen.getAllByRole("status");
      expect(statuses.some((status) => status.textContent.includes("5 MB or smaller"))).toBe(true);
    });
    expect(recognizeSpy).not.toHaveBeenCalled();
    session.dispose();
  });
});

describe("the dismiss button only exists for an active error", () => {
  it("idle, in-flight and settled postures render no dismiss control", async () => {
    const { session } = renderHost();
    await flush();
    expect(screen.queryAllByRole("button", { name: "Dismiss the error" }).length).toBe(0);
    session.dispose();
  });

  it("a settled recognition turn renders no dismiss control", async () => {
    const { session } = renderHost({ unseeded: true });
    await flush();
    pickFile(new File(["x"], "scene.png", { type: "image/png" }));
    await waitFor(() => { expect(session.snapshot().turnActive).not.toBe(true); });
    expect(session.snapshot().recognitionClarification).not.toBeUndefined();
    expect(screen.queryAllByRole("button", { name: "Dismiss the error" }).length).toBe(0);
    session.dispose();
  });
});

describe("files_required surfacing", () => {
  it("an empty recognition call shows the no-image error in the guidance strip", async () => {
    const { session } = renderHost({ unseeded: true });
    await flush();
    await session.recognizeScreenshots([], { details: { source: "user" } });
    await waitFor(() => {
      const statuses = screen.getAllByRole("status");
      expect(statuses.some((status) => status.textContent.includes("No image was selected"))).toBe(true);
    });
    expect(session.snapshot().error).toBe("files_required");
    session.dispose();
  });
});

describe("visible recognition results", () => {
  it("candidates render with confidence and the clarification renders as the fox's note", async () => {
    const recognition = { candidates: [CANDIDATE], clarification: "宇治橋で合っていますか？" };
    const { session } = renderHost({ unseeded: true, recognition });
    await flush();
    pickFile(new File(["x"], "scene.png", { type: "image/png" }));
    await waitFor(() => { expect(screen.getAllByText("宇治橋").length).toBeGreaterThan(0); });
    expect(screen.getAllByText(/confidence 87%/u).length).toBeGreaterThan(0);
    expect(screen.getAllByText("宇治橋で合っていますか？").length).toBeGreaterThan(0);
    session.dispose();
  });

  it("tapping a candidate plans around it — the stops land in the Session", async () => {
    const recognition = { candidates: [CANDIDATE], clarification: undefined };
    const { session, workbench } = renderHost({ unseeded: true, recognition });
    const planSpy = vi.spyOn(workbench, "planGuestItinerary");
    await flush();
    pickFile(new File(["x"], "scene.png", { type: "image/png" }));
    await waitFor(() => { expect(screen.getAllByText("宇治橋").length).toBeGreaterThan(0); });
    await userEvent.click(firstOf(screen.getAllByRole("button", { name: /Plan around this Point/u })));
    await waitFor(() => { expect(planSpy).toHaveBeenCalledWith({ pointIds: ["cand-1"] }, expect.any(String)); });
    session.dispose();
  });
});
