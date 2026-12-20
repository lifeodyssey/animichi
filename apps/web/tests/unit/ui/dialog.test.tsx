/**
 * @vitest-environment jsdom
 *
 * SUT: `Dialog` (`src/components/ui/Dialog`) — the accessible modal/drawer.
 * Behavioural contracts: closed renders nothing, open renders a named
 * `dialog` in a portal, Escape closes, the named close control closes, and
 * `onOpenChange` reports the transition back to the caller.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { Dialog, DialogClose } from "../../../src/components/ui/Dialog";
import { Button } from "../../../src/components/ui/Button";

afterEach(cleanup);

function ControlledDialog({ initialOpen = false }: Readonly<{ initialOpen?: boolean }>) {
  const [open, setOpen] = useState(initialOpen);
  return <Dialog open={open} onOpenChange={setOpen} title="ルートを保存">保存の本文</Dialog>;
}

async function expectDialogGone(): Promise<void> {
  await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
}

function TriggeredDialog() {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen} title="ルートを保存" trigger={<button type="button">開く</button>}>保存の本文</Dialog>;
}

describe("Dialog", () => {
  it("renders nothing while closed", () => {
    render(<ControlledDialog />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the trigger prop opens the dialog from the same root", async () => {
    render(<TriggeredDialog />);
    await userEvent.click(screen.getByRole("button", { name: "開く" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("Escape closes a trigger-opened dialog", async () => {
    render(<TriggeredDialog />);
    await userEvent.click(screen.getByRole("button", { name: "開く" }));
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await expectDialogGone();
  });

  it("open renders a dialog named by its title", () => {
    render(<ControlledDialog initialOpen />);
    expect(screen.getByRole("dialog", { name: "ルートを保存" })).toBeTruthy();
    expect(screen.getByText("保存の本文")).toBeTruthy();
  });

  it("Escape closes the dialog", async () => {
    render(<ControlledDialog initialOpen />);
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await expectDialogGone();
  });

  it("the close control closes the dialog", async () => {
    render(<ControlledDialog initialOpen />);
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await screen.findByRole("button", { name: "閉じる" }));
    expect(dialog).toBeTruthy();
    await expectDialogGone();
  });

});

describe("Dialog controlled transitions", () => {
  it("reports open transitions to the caller", async () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<Dialog open onOpenChange={onOpenChange} title="t">x</Dialog>);
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => { expect(onOpenChange).toHaveBeenCalledWith(false); });
    rerender(<Dialog open={false} onOpenChange={onOpenChange} title="t">x</Dialog>);
    await expectDialogGone();
  });

  it("a caller-composed DialogClose inside the body closes the dialog", async () => {
    function CloseDemo() {
      const [open, setOpen] = useState(true);
      return <Dialog open={open} onOpenChange={setOpen} title="設定"><DialogClose className="ui-tap">とじる</DialogClose></Dialog>;
    }
    render(<CloseDemo />);
    await screen.findByRole("dialog");
    await userEvent.click(screen.getByRole("button", { name: "とじる" }));
    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
  });

  it("renders the description when given", async () => {
    render(<Dialog open onOpenChange={vi.fn()} title="設定" description="端末をまたぎます">x</Dialog>);
    await screen.findByRole("dialog");
    expect(screen.getByText("端末をまたぎます")).toBeTruthy();
  });
});

function WashiButtonTriggeredDialog() {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen} title="ルートを保存" trigger={<Button>開く</Button>}>保存の本文</Dialog>;
}

describe("Dialog focus restoration", () => {
  it("closing via the close control returns focus to the Washi Button trigger", async () => {
    render(<WashiButtonTriggeredDialog />);
    const trigger = screen.getByRole("button", { name: "開く" });
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    await expectDialogGone();
    await waitFor(() => { expect(document.activeElement).toBe(trigger); });
  });

  it("Escape returns focus to the Washi Button trigger", async () => {
    render(<WashiButtonTriggeredDialog />);
    const trigger = screen.getByRole("button", { name: "開く" });
    await userEvent.click(trigger);
    await userEvent.keyboard("{Escape}");
    await expectDialogGone();
    await waitFor(() => { expect(document.activeElement).toBe(trigger); });
  });
});
