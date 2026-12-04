/** @vitest-environment jsdom */
import { within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

/**
 * SUT: `tests/setup/query-error-text.ts`, which every unit file loads. A failed
 * Testing Library query still reports the document it searched, but that text is
 * built only when the error is read — never for the retries a `findBy*` throws
 * away while the page it waits on is still rendering.
 */

const elementOuterHtml = Object.getOwnPropertyDescriptor(Element.prototype, "outerHTML");

/** A container that counts the document snapshots taken of it: every snapshot
 * of a failed query ends by reading the container's `outerHTML`. */
function snapshotCountingContainer() {
  const container = document.createElement("section");
  container.innerHTML = "<p>stream still rendering</p>";
  const snapshots = { taken: 0 };
  Object.defineProperty(container, "outerHTML", {
    get: () => {
      snapshots.taken += 1;
      return String(elementOuterHtml?.get?.call(container));
    },
  });
  return { container, snapshots };
}

describe("the error text of a failed query", () => {
  it("still shows the searched document when a synchronous query fails", () => {
    const { container } = snapshotCountingContainer();
    expect(() => within(container).getByText("宇治橋")).toThrow(/stream still rendering/);
  });

  it("still shows the searched document when a findBy gives up", async () => {
    const { container } = snapshotCountingContainer();
    const gaveUp = within(container).findByText("宇治橋", undefined, { timeout: 0 });
    await expect(gaveUp).rejects.toThrow(/stream still rendering/);
  });

  it("is never built for the retries a findBy discards before it succeeds", async () => {
    const { container, snapshots } = snapshotCountingContainer();
    const found = within(container).findByText("宇治橋");
    container.append(Object.assign(document.createElement("p"), { textContent: "宇治橋" }));
    await found;
    expect(snapshots.taken).toBe(0);
  });
});
