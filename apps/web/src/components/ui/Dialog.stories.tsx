import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { useState } from "react";
import { Button } from "./Button";
import { Dialog, DialogTrigger } from "./Dialog";

const meta = {
  title: "Washi/Primitives/Dialog",
  parameters: { layout: "centered" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function DialogDemo() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen} title="ルートを保存" description="ログインすると端末をまたいで開けます">
      <p className="text-body text-ink">ゲストの下書きはこの端末に残ります。</p>
    </Dialog>
  );
}

function TriggeredDemo() {
  const [open, setOpen] = useState(false);
  const trigger = <DialogTrigger className="v4-focus-ring min-h-11 rounded-full bg-inari px-5 text-body font-medium text-on-inari">保存ダイアログを開く</DialogTrigger>;
  return (
    <>
      {trigger}<Dialog open={open} onOpenChange={setOpen} title="ルートを保存"><Button variant="primary">保存する</Button></Dialog>
    </>
  );
}

function InitiallyOpenDemo() {
  const [open, setOpen] = useState(true);
  return <Dialog open={open} onOpenChange={setOpen} title="設定">アカウントとキーの設定をここで開きます。</Dialog>;
}

export const Open: Story = {
  render: () => <InitiallyOpenDemo />,
  play: async () => {
    const dialog = await within(document.body).findByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(within(dialog).getByText("設定")).toBeVisible();
  },
};

export const ClosedByDefault: Story = {
  render: () => <DialogDemo />,
  play: async () => {
    await expect(within(document.body).queryByRole("dialog")).toBeNull();
  },
};

export const EscapeDismisses: Story = {
  render: () => <TriggeredDemo />,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "保存ダイアログを開く" }));
    await within(document.body).findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(async () => { await expect(within(document.body).queryByRole("dialog")).toBeNull(); });
  },
};

export const CloseButtonDismisses: Story = {
  render: () => <TriggeredDemo />,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "保存ダイアログを開く" }));
    const dialog = await within(document.body).findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "閉じる" }));
    await waitFor(async () => { await expect(within(document.body).queryByRole("dialog")).toBeNull(); });
  },
};

export const FocusTrappedInside: Story = {
  render: () => <TriggeredDemo />,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "保存ダイアログを開く" }));
    const dialog = await within(document.body).findByRole("dialog");
    await waitFor(async () => { await expect(dialog.contains(document.activeElement)).toBe(true); });
  },
};
