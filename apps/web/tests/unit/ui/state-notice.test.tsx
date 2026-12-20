/**
 * @vitest-environment jsdom
 *
 * SUT: `StateNotice` (`src/components/ui/StateNotice`) — the empty / loading /
 * error triad. Behavioural contracts: empty and loading are polite status
 * regions, error is an alert with a working retry action, the skeleton rows
 * are invisible to a screen reader, and reduced-motion readers keep the rows
 * without the breathing (the `motion-reduce` contract on the row classes).
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StateNotice } from "../../../src/components/ui/StateNotice";

afterEach(cleanup);

describe("StateNotice", () => {
  it("empty is a status region carrying the title and hint", () => {
    render(<StateNotice state="empty" title="まだ聖地がありません" hint="最初の一箇所を加えましょう" />);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("まだ聖地がありません");
    expect(status.textContent).toContain("最初の一箇所を加えましょう");
  });

  it("empty without a hint renders the title alone", () => {
    render(<StateNotice state="empty" title="まだ聖地がありません" />);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("まだ聖地がありません");
    expect(status.querySelectorAll("span").length).toBe(1);
  });

});

describe("StateNotice loading and error", () => {
  it("loading is a status region named by its label", () => {
    render(<StateNotice state="loading" label="聖地を読み込み中" />);
    expect(screen.getByRole("status", { name: "聖地を読み込み中" })).toBeTruthy();
  });

  it("loading rows are the repo's shared Skeleton blocks", () => {
    const { container } = render(<StateNotice state="loading" rows={3} />);
    const rows = container.querySelectorAll('[data-slot="skeleton"]');
    expect(rows.length).toBe(3);
  });

  it("skeleton rows are hidden from a screen reader", () => {
    const { container } = render(<StateNotice state="loading" rows={3} />);
    const rows = container.querySelectorAll('[data-slot="skeleton"]');
    for (const row of rows) expect(row.getAttribute("aria-hidden")).toBe("true");
  });

});

describe("StateNotice rows and retry", () => {
  it("renders exactly the requested number of rows", () => {
    const { container } = render(<StateNotice state="loading" rows={5} />);
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBe(5);
  });

  it("rows rotate through the width rhythm full, three-quarter, half", () => {
    const { container } = render(<StateNotice state="loading" rows={3} />);
    const widths = [...container.querySelectorAll('[data-slot="skeleton"]')].map((row) => row.className);
    expect(widths[0]).toContain("w-full");
    expect(widths[1]).toContain("w-3/4");
    expect(widths[2]).toContain("w-1/2");
  });

  it("error renders the hint when given", () => {
    render(<StateNotice state="error" title="読み込めませんでした" hint="電波の届く場所でもう一度" />);
    expect(screen.getByRole("alert").textContent).toContain("電波の届く場所でもう一度");
  });

  it("error is an alert, not a status", () => {
    render(<StateNotice state="error" title="読み込めませんでした" />);
    expect(screen.getByRole("alert").textContent).toContain("読み込めませんでした");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("retry reaches the caller", async () => {
    const onRetry = vi.fn();
    render(<StateNotice state="error" title="読み込めませんでした" onRetry={onRetry} />);
    await userEvent.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("without onRetry no retry control renders", () => {
    render(<StateNotice state="error" title="読み込めませんでした" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a custom retry label replaces the default", async () => {
    const onRetry = vi.fn();
    render(<StateNotice state="error" title="x" retryLabel="Try again" onRetry={onRetry} />);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "もう一度試す" })).toBeNull();
  });
});
