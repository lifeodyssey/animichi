/**
 * `DeferredAuthDrawer` stories — the full lifecycle of the save-triggered
 * drawer in one 0-mock workshop: the guest magic-link form, submitting,
 * sent confirmation, send failure with retry, the pending auth probe, and
 * the signed-in claim (claiming → claimed, plus the recoverable error).
 * Every control is the real drawer wired to plain async callbacks — exactly
 * the contract the browser seam fulfills.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { useState } from "react";
import type { ReactNode } from "react";
import type { AuthStatusView } from "../../platform/ports";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import type { StoryLocale } from "../../../.storybook/storybook-copy";
import { DeferredAuthDrawer } from "./DeferredAuthDrawer";
import { deferredAuthStoryLabels, deferredCopy } from "./stories-copy";

const meta = {
  title: "Washi/Auth/DeferredAuthDrawer",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const NEVER = new Promise<void>(() => undefined);

function harness(l: StoryLocale) {
  return { labels: deferredAuthStoryLabels(l), routeTitle: deferredCopy("routeTitle", l) };
}

type ScenarioProps = Readonly<{
  l: StoryLocale;
  authStatus: AuthStatusView;
  onSendMagicLink: (email: string) => Promise<void>;
  onClaimGuestDraft?: () => Promise<void>;
  initialEmail?: string;
}>;

function Scenario({ l, authStatus, onSendMagicLink, onClaimGuestDraft, initialEmail }: ScenarioProps) {
  const [open, setOpen] = useState(true);
  const { labels, routeTitle } = harness(l);
  return (
    <DeferredAuthDrawer open={open} onOpenChange={setOpen} routeTitle={routeTitle} authStatus={authStatus} onSendMagicLink={onSendMagicLink} onClaimGuestDraft={onClaimGuestDraft ?? immediateClaim} labels={labels} initialEmail={initialEmail} />
  );
}

function immediateSend(): (email: string) => Promise<void> {
  return () => Promise.resolve(undefined);
}

function immediateClaim(): Promise<void> {
  return Promise.resolve(undefined);
}

function pendingSend(): (email: string) => Promise<void> {
  return () => NEVER;
}

function failingThenOkSend(): (email: string) => Promise<void> {
  let calls = 0;
  return () => {
    calls += 1;
    return calls === 1 ? Promise.reject(new Error("offline")) : Promise.resolve(undefined);
  };
}

function DrawerFrame({ children }: Readonly<{ children: ReactNode }>) {
  return <div className="min-h-[320px]">{children}</div>;
}

export const IdleSignedOut: Story = {
  name: "Idle · signed-out guest form",
  render: (_args, context) => <DrawerFrame><Scenario l={storyLocaleOf(context.globals)} authStatus={{ status: "signed_out" }} onSendMagicLink={immediateSend()} /></DrawerFrame>,
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const root = within(canvasElement.ownerDocument.body);
    await expect(await root.findByRole("textbox", { name: deferredCopy("emailLabel", l) })).toBeVisible();
    await expect(root.getByRole("button", { name: deferredCopy("submitLabel", l) })).toBeVisible();
  },
};

export const Submitting: Story = {
  name: "Submitting · send in flight",
  render: (_args, context) => <DrawerFrame><Scenario l={storyLocaleOf(context.globals)} authStatus={{ status: "signed_out" }} onSendMagicLink={pendingSend()} initialEmail="fan@example.com" /></DrawerFrame>,
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const root = within(canvasElement.ownerDocument.body);
    await userEvent.click(await root.findByRole("button", { name: deferredCopy("submitLabel", l) }));
    await expect(await root.findByRole("button", { name: deferredCopy("sendingLabel", l) })).toBeDisabled();
  },
};

export const SentConfirmation: Story = {
  name: "Sent · confirmation with resend and change email",
  render: (_args, context) => <DrawerFrame><Scenario l={storyLocaleOf(context.globals)} authStatus={{ status: "signed_out" }} onSendMagicLink={immediateSend()} initialEmail="fan@example.com" /></DrawerFrame>,
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const root = within(canvasElement.ownerDocument.body);
    await userEvent.click(await root.findByRole("button", { name: deferredCopy("submitLabel", l) }));
    await expect(await root.findByText(deferredCopy("sentHeading", l))).toBeVisible();
    await expect(root.getByRole("button", { name: deferredCopy("resendLabel", l) })).toBeVisible();
    await expect(root.getByRole("button", { name: deferredCopy("changeEmailLabel", l) })).toBeVisible();
  },
};

export const SendError: Story = {
  name: "Error · send failure recovers through retry",
  render: (_args, context) => <DrawerFrame><Scenario l={storyLocaleOf(context.globals)} authStatus={{ status: "signed_out" }} onSendMagicLink={failingThenOkSend()} initialEmail="fan@example.com" /></DrawerFrame>,
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const root = within(canvasElement.ownerDocument.body);
    await userEvent.click(await root.findByRole("button", { name: deferredCopy("submitLabel", l) }));
    await expect(await root.findByText(deferredCopy("sendErrorTitle", l))).toBeVisible();
    await userEvent.click(root.getByRole("button", { name: deferredCopy("retryLabel", l) }));
    await expect(await root.findByText(deferredCopy("sentHeading", l))).toBeVisible();
  },
};

export const ValidationError: Story = {
  name: "Idle · invalid email shows the inline field error",
  render: (_args, context) => <DrawerFrame><Scenario l={storyLocaleOf(context.globals)} authStatus={{ status: "signed_out" }} onSendMagicLink={immediateSend()} initialEmail="not-an-email" /></DrawerFrame>,
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const root = within(canvasElement.ownerDocument.body);
    await userEvent.click(await root.findByRole("button", { name: deferredCopy("submitLabel", l) }));
    await expect(await root.findByText(deferredCopy("emailInvalidError", l))).toBeVisible();
  },
};

export const PendingAuth: Story = {
  name: "Pending · calm auth probe, never the login form",
  render: (_args, context) => <DrawerFrame><Scenario l={storyLocaleOf(context.globals)} authStatus={{ status: "pending" }} onSendMagicLink={immediateSend()} /></DrawerFrame>,
  play: async ({ canvasElement }) => {
    const root = within(canvasElement.ownerDocument.body);
    await expect(await root.findByRole("status")).toBeVisible();
    await expect(root.queryByRole("textbox")).toBeNull();
  },
};

export const Claiming: Story = {
  name: "Claiming · signed-in draft claim in flight",
  render: (_args, context) => <DrawerFrame><Scenario l={storyLocaleOf(context.globals)} authStatus={{ status: "signed_in", accountId: "acc1" }} onSendMagicLink={immediateSend()} onClaimGuestDraft={() => NEVER} /></DrawerFrame>,
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const root = within(canvasElement.ownerDocument.body);
    await expect(await root.findByText(deferredCopy("claimBody", l))).toBeVisible();
    await expect(root.queryByRole("textbox")).toBeNull();
  },
};

export const Claimed: Story = {
  name: "Claimed · idempotent confirmation",
  render: (_args, context) => <DrawerFrame><Scenario l={storyLocaleOf(context.globals)} authStatus={{ status: "signed_in", accountId: "acc1" }} onSendMagicLink={immediateSend()} /></DrawerFrame>,
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const root = within(canvasElement.ownerDocument.body);
    await expect(await root.findByText(deferredCopy("claimedHeading", l))).toBeVisible();
    await expect(root.getByText(deferredCopy("claimedBody", l))).toBeVisible();
  },
};

export const ClaimError: Story = {
  name: "Error · claim failure recovers through retry",
  render: (_args, context) => <DrawerFrame><ClaimErrorScenario l={storyLocaleOf(context.globals)} /></DrawerFrame>,
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const root = within(canvasElement.ownerDocument.body);
    await expect(await root.findByText(deferredCopy("claimErrorTitle", l))).toBeVisible();
    await userEvent.click(root.getByRole("button", { name: deferredCopy("retryLabel", l) }));
    await expect(await root.findByText(deferredCopy("claimedHeading", l))).toBeVisible();
  },
};

function failingThenOkClaim(): () => Promise<void> {
  let calls = 0;
  return () => {
    calls += 1;
    return calls === 1 ? Promise.reject(new Error("offline")) : Promise.resolve(undefined);
  };
}

function ClaimErrorScenario({ l }: Readonly<{ l: StoryLocale }>) {
  return <Scenario l={l} authStatus={{ status: "signed_in", accountId: "acc1" }} onSendMagicLink={immediateSend()} onClaimGuestDraft={failingThenOkClaim()} />;
}
