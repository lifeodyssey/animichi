import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { useState } from "react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { type StoryLocale, copy, storyLocaleOf } from "../../../.storybook/storybook-copy";

const meta = {
  title: "Washi/Primitives/Dialog",
  parameters: { layout: "centered" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function c(l: StoryLocale, key: Parameters<typeof copy>[0]): string {
  return copy(key, l);
}

function DialogDemo({ l }: Readonly<{ l: StoryLocale }>) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen} title={c(l, "saveRoute")} description={c(l, "crossDeviceHint")} closeLabel={c(l, "close")}>
      <p className="text-body text-ink">{c(l, "guestDraftHint")}</p>
    </Dialog>
  );
}

/* The activator is passed as the `trigger` prop so Base UI renders it inside
 * the same `Dialog.Root` as the popup — a standalone trigger element outside
 * the root throws Base UI error #79 and the dialog never opens. */
function TriggeredDemo({ l }: Readonly<{ l: StoryLocale }>) {
  const [open, setOpen] = useState(false);
  const trigger = <Button variant="primary">{c(l, "openSaveDialog")}</Button>;
  return <Dialog open={open} onOpenChange={setOpen} title={c(l, "saveRoute")} closeLabel={c(l, "close")} trigger={trigger}><Button variant="primary">{c(l, "saveAction")}</Button></Dialog>;
}

function InitiallyOpenDemo({ l }: Readonly<{ l: StoryLocale }>) {
  const [open, setOpen] = useState(true);
  return <Dialog open={open} onOpenChange={setOpen} title={c(l, "settingsTitle")} closeLabel={c(l, "close")}>{c(l, "settingsBody")}</Dialog>;
}

export const Open: Story = {
  render: (_args, context) => <InitiallyOpenDemo l={storyLocaleOf(context.globals)} />,
  play: async ({ globals }) => {
    const dialog = await within(document.body).findByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(within(dialog).getByText(copy("settingsTitle", storyLocaleOf(globals)))).toBeVisible();
  },
};

export const ClosedByDefault: Story = {
  render: (_args, context) => <DialogDemo l={storyLocaleOf(context.globals)} />,
  play: async () => {
    await expect(within(document.body).queryByRole("dialog")).toBeNull();
  },
};

export const EscapeDismisses: Story = {
  render: (_args, context) => <TriggeredDemo l={storyLocaleOf(context.globals)} />,
  play: async ({ canvasElement, globals }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: copy("openSaveDialog", storyLocaleOf(globals)) }));
    await within(document.body).findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(async () => { await expect(within(document.body).queryByRole("dialog")).toBeNull(); });
  },
};

export const CloseButtonDismisses: Story = {
  render: (_args, context) => <TriggeredDemo l={storyLocaleOf(context.globals)} />,
  play: async ({ canvasElement, globals }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: copy("openSaveDialog", storyLocaleOf(globals)) }));
    const dialog = await within(document.body).findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: copy("close", storyLocaleOf(globals)) }));
    await waitFor(async () => { await expect(within(document.body).queryByRole("dialog")).toBeNull(); });
  },
};

export const FocusTrappedInside: Story = {
  render: (_args, context) => <TriggeredDemo l={storyLocaleOf(context.globals)} />,
  play: async ({ canvasElement, globals }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: copy("openSaveDialog", storyLocaleOf(globals)) }));
    const dialog = await within(document.body).findByRole("dialog");
    await waitFor(async () => { await expect(dialog.contains(document.activeElement)).toBe(true); });
  },
};
