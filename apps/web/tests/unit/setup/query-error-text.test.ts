/** @vitest-environment jsdom */
import { within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * SUT: `tests/setup/query-error-text.ts`, which every unit file loads. A failed
 * Testing Library query still reports the document it searched, but that text is
 * built only when the error is read — never for the retries a `findBy*` throws
 * away while the page it waits on is still rendering.
 */

/** A container whose document snapshots are counted: Testing Library's snapshot
 * of a failed query ends by reading the container's `outerHTML`. */
function snapshotCountedContainer() {
  const container = document.createElement("section");
  container.innerHTML = "<p>stream still rendering</p>";
  return { container, snapshots: vi.spyOn(container, "outerHTML", "get") };
}

describe("the error text of a failed query", () => {
  it("still shows the searched document when a synchronous query fails", () => {
    const { container, snapshots } = snapshotCountedContainer();
    expect(() => within(container).getByText("宇治橋")).toThrow(/stream still rendering/);
    expect(snapshots).toHaveBeenCalled();
  });

  it("still shows the searched document when a findBy gives up", async () => {
    const { container } = snapshotCountedContainer();
    const gaveUp = within(container).findByText("宇治橋", undefined, { timeout: 0 });
    await expect(gaveUp).rejects.toThrow(/stream still rendering/);
  });

  it("is never built for the retries a findBy discards before it succeeds", async () => {
    const { container, snapshots } = snapshotCountedContainer();
    const found = within(container).findByText("宇治橋");
    container.append(Object.assign(document.createElement("p"), { textContent: "宇治橋" }));
    await found;
    expect(snapshots).not.toHaveBeenCalled();
  });
});
