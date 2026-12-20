/**
 * @vitest-environment jsdom
 *
 * SUT: `Badge` / `Chip` (`src/components/ui/Badge`) — status markers and the
 * operable chip. Behavioural contracts: a Badge is inert text, a selectable
 * Chip is a button whose `aria-pressed` mirrors the selection, a dismissible
 * Chip exposes a named 44px dismiss control that never overlaps selection
 * semantics, and the Bangumi hue arrives as `--bangumi-hue` on the marker.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Badge, Chip } from "../../../src/components/ui/Badge";

afterEach(cleanup);

describe("Badge", () => {
  it("renders its text without an interactive role", () => {
    render(<Badge>聖地</Badge>);
    expect(screen.getByText("聖地")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("carries the Bangumi hue as a custom property", () => {
    render(<Badge bangumiHue={250}>ユーフォ</Badge>);
    const badge = screen.getByText("ユーフォ");
    expect(badge.style.getPropertyValue("--bangumi-hue")).toBe("250");
  });

  it("applies the bangumi ground class when a hue is set", () => {
    render(<Badge bangumiHue={28}>ユーフォ</Badge>);
    expect(screen.getByText("ユーフォ").className).toContain("bg-bangumi");
  });

  it("hanko tone reads as the checked-in stamp", () => {
    render(<Badge tone="hanko">巡礼済</Badge>);
    expect(screen.getByText("巡礼済").className).toContain("bg-hanko");
  });
});

describe("Chip", () => {
  it("selection toggles aria-pressed through the caller", async () => {
    const onSelect = vi.fn();
    render(<Chip selected={false} onSelect={onSelect}>宇治橋</Chip>);
    const chip = screen.getByRole("button", { name: "宇治橋" });
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    await userEvent.click(chip);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("a selected chip reports pressed", () => {
    render(<Chip selected onSelect={vi.fn()}>宇治橋</Chip>);
    expect(screen.getByRole("button", { name: "宇治橋" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("dismiss fires onDismiss from its own named control", async () => {
    const onSelect = vi.fn();
    const onDismiss = vi.fn();
    render(<Chip onSelect={onSelect} onDismiss={onDismiss} dismissLabel="取り除く">三室戸寺</Chip>);
    await userEvent.click(screen.getByRole("button", { name: "取り除く" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("the dismiss control carries the 44px square tap hook", () => {
    render(<Chip onSelect={vi.fn()} onDismiss={vi.fn()} dismissLabel="取り除く">三室戸寺</Chip>);
    const dismiss = screen.getByRole("button", { name: "取り除く" });
    expect(dismiss.className).toContain("ui-tap-icon");
  });

  it("disabled blocks selection", async () => {
    const onSelect = vi.fn();
    render(<Chip disabled onSelect={onSelect}>平等院</Chip>);
    const chip = screen.getByRole("button", { name: "平等院" });
    expect((chip as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(chip);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("the label text stays readable without a select handler", () => {
    render(<Chip>黄檗山萬福寺</Chip>);
    expect(screen.getByRole("button", { name: "黄檗山萬福寺" })).toBeTruthy();
  });

  it("a non-neutral unselected chip frames itself transparently", () => {
    const { container } = render(<Chip tone="fox" onSelect={vi.fn()}>宇治橋</Chip>);
    const frame = container.firstElementChild;
    expect(frame?.className).toContain("border-transparent");
    expect(frame?.className).not.toContain("border-inari");
  });
});
