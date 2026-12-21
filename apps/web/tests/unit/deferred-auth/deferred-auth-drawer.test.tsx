/** @vitest-environment jsdom */
/**
 * Behavioral tests of `DeferredAuthDrawer`: the full magic-link lifecycle
 * (idle → validation error → submitting → sent → resend / change email →
 * send failure with retry), the idempotent claim lifecycle for a signed-in
 * visitor, and the calm pending state. The drawer is transport-free, so the
 * tests wire plain async callbacks exactly like the browser seam does.
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeferredAuthDrawer } from "../../../src/features/deferred-auth/DeferredAuthDrawer";
import type { DeferredAuthDrawerProps } from "../../../src/features/deferred-auth/DeferredAuthDrawer";

afterEach(cleanup);

type Overrides = Partial<DeferredAuthDrawerProps>;

function renderDrawer(overrides: Overrides = {}) {
  const props: DeferredAuthDrawerProps = {
    open: true,
    onOpenChange: vi.fn(),
    authStatus: { status: "signed_out" },
    onSendMagicLink: vi.fn(() => Promise.resolve(undefined)),
    onClaimGuestDraft: vi.fn(() => Promise.resolve(undefined)),
    ...overrides,
  };
  return { ...render(<DeferredAuthDrawer {...props} />), props };
}

async function typeEmail(value: string) {
  const input = await screen.findByRole("textbox", { name: "メールアドレス" });
  await userEvent.clear(input);
  await userEvent.type(input, value);
  return input;
}

async function sendValidEmail(value = "a@example.com") {
  await typeEmail(value);
  await submitForm();
  await screen.findByText("メールを送りました");
}

async function submitForm() {
  await userEvent.click(screen.getByRole("button", { name: "マジックリンクを送る" }));
}

describe("pending auth status", () => {
  it("shows a calm loading notice instead of the sign-in form", async () => {
    renderDrawer({ authStatus: { status: "pending" }, routeTitle: "宇治の一日" });
    await waitFor(() => { expect(screen.getByRole("status")).toBeTruthy(); });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText(/宇治の一日/u)).toBeTruthy();
  });
});

describe("guest magic-link flow", () => {
  it("renders the save context and email form when signed out", async () => {
    renderDrawer();
    expect(await screen.findByRole("textbox", { name: "メールアドレス" })).toBeTruthy();
    expect(screen.getByText(/どの端末からでも開けます/u)).toBeTruthy();
  });

  it("validates the email format on submit without calling the callback", async () => {
    const { props } = renderDrawer();
    await typeEmail("not-an-email");
    await submitForm();
    expect(await screen.findByText("メールアドレスの形式が正しくありません")).toBeTruthy();
    expect(props.onSendMagicLink).not.toHaveBeenCalled();
  });

  it("requires a non-empty email", async () => {
    const { props } = renderDrawer();
    await screen.findByRole("textbox", { name: "メールアドレス" });
    await submitForm();
    expect(await screen.findByText("メールアドレスを入力してください")).toBeTruthy();
    expect(props.onSendMagicLink).not.toHaveBeenCalled();
  });

  it("sends the normalized email and shows the sent confirmation", async () => {
    const { props } = renderDrawer();
    await typeEmail("  Fan@Example.com ");
    await submitForm();
    expect(await screen.findByText("メールを送りました")).toBeTruthy();
    expect(props.onSendMagicLink).toHaveBeenCalledExactlyOnceWith("fan@example.com");
    expect(screen.getByText(/fan@example\.com/u)).toBeTruthy();
  });

});

describe("resend, edit and recovery", () => {
  it("guards against double-submit while the send is in flight", async () => {
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const onSendMagicLink = vi.fn(() => pending);
    renderDrawer({ onSendMagicLink });
    await typeEmail("a@example.com");
    const form = await screen.findByRole("form", { name: "旅程を保存する" });
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => { expect(onSendMagicLink).toHaveBeenCalled(); });
    expect(onSendMagicLink).toHaveBeenCalledTimes(1);
    release();
    await screen.findByText("メールを送りました");
  });

  it("keeps the confirmation visible during resend and sends again to the same address", async () => {
    const { props } = renderDrawer();
    await sendValidEmail();
    await userEvent.click(screen.getByRole("button", { name: "もう一度送る" }));
    await waitFor(() => { expect(props.onSendMagicLink).toHaveBeenCalledTimes(2); });
    expect(props.onSendMagicLink).toHaveBeenLastCalledWith("a@example.com");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("returns to the form with the email intact on change email", async () => {
    renderDrawer();
    await sendValidEmail();
    await userEvent.click(screen.getByRole("button", { name: "メールアドレスを変更" }));
    const input = await screen.findByRole("textbox", { name: "メールアドレス" });
    expect((input as HTMLInputElement).value).toBe("a@example.com");
  });

  it("shows a recoverable error notice when the send fails and retries on the retry button", async () => {
    const onSendMagicLink = vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValue(undefined);
    renderDrawer({ onSendMagicLink });
    await typeEmail("a@example.com");
    await submitForm();
    expect(await screen.findByText("メールを送れませんでした")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByText("メールを送りました")).toBeTruthy();
    expect(onSendMagicLink).toHaveBeenCalledTimes(2);
  });

  it("prefills the email input from initialEmail", async () => {
    renderDrawer({ initialEmail: "prefill@example.com" });
    const input = await screen.findByRole("textbox", { name: "メールアドレス" });
    expect((input as HTMLInputElement).value).toBe("prefill@example.com");
  });
});

describe("signed-in claim flow", () => {
  it("claims the guest draft exactly once on mount and confirms", async () => {
    const onClaimGuestDraft = vi.fn(() => Promise.resolve(undefined));
    renderDrawer({ authStatus: { status: "signed_in", accountId: "acc1" }, onClaimGuestDraft });
    expect(await screen.findByText("引き継ぎが完了しました")).toBeTruthy();
    expect(onClaimGuestDraft).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("shows a recoverable error when the claim fails and retries idempotently", async () => {
    const onClaimGuestDraft = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    renderDrawer({ authStatus: { status: "signed_in", accountId: "acc1" }, onClaimGuestDraft });
    expect(await screen.findByText("引き継げませんでした")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByText("引き継ぎが完了しました")).toBeTruthy();
    expect(onClaimGuestDraft).toHaveBeenCalledTimes(2);
  });

  it("never fires a duplicate concurrent claim", async () => {
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const onClaimGuestDraft = vi.fn(() => pending);
    renderDrawer({ authStatus: { status: "signed_in", accountId: "acc1" }, onClaimGuestDraft });
    await waitFor(() => { expect(onClaimGuestDraft).toHaveBeenCalledTimes(1); });
    release();
    await screen.findByText("引き継ぎが完了しました");
    expect(onClaimGuestDraft).toHaveBeenCalledTimes(1);
  });

  it("shows the claim confirmation on close and reopen without re-firing the claim", async () => {
    const onClaimGuestDraft = vi.fn(() => Promise.resolve(undefined));
    const signedIn = { status: "signed_in", accountId: "acc1" } as const;
    const { rerender } = renderDrawer({ authStatus: signedIn, onClaimGuestDraft });
    await screen.findByText("引き継ぎが完了しました");
    expect(onClaimGuestDraft).toHaveBeenCalledTimes(1);
    rerender(<DeferredAuthDrawer open={false} onOpenChange={vi.fn()} authStatus={signedIn} onSendMagicLink={vi.fn(() => Promise.resolve(undefined))} onClaimGuestDraft={onClaimGuestDraft} />);
    await waitFor(() => { expect(screen.queryByText("引き継ぎが完了しました")).toBeNull(); });
    rerender(<DeferredAuthDrawer open onOpenChange={vi.fn()} authStatus={signedIn} onSendMagicLink={vi.fn(() => Promise.resolve(undefined))} onClaimGuestDraft={onClaimGuestDraft} />);
    await screen.findByText("引き継ぎが完了しました");
    expect(onClaimGuestDraft).toHaveBeenCalledTimes(1);
  });

});

function openDrawerElement(authStatus: DeferredAuthDrawerProps["authStatus"], onClaimGuestDraft: () => Promise<void>) {
  return <DeferredAuthDrawer open onOpenChange={vi.fn()} authStatus={authStatus} onSendMagicLink={vi.fn(() => Promise.resolve(undefined))} onClaimGuestDraft={onClaimGuestDraft} />;
}

describe("account switching while the drawer stays open", () => {
  const accountA = { status: "signed_in", accountId: "account-a" } as const;
  const accountB = { status: "signed_in", accountId: "account-b" } as const;

  it("starts a fresh claim when the signed-in account changes while open", async () => {
    const onClaimGuestDraft = vi.fn(() => Promise.resolve(undefined));
    const { rerender } = renderDrawer({ authStatus: accountA, onClaimGuestDraft });
    await screen.findByText("引き継ぎが完了しました");
    expect(onClaimGuestDraft).toHaveBeenCalledTimes(1);
    rerender(openDrawerElement(accountB, onClaimGuestDraft));
    await waitFor(() => { expect(onClaimGuestDraft).toHaveBeenCalledTimes(2); });
    await screen.findByText("引き継ぎが完了しました");
    expect(onClaimGuestDraft).toHaveBeenCalledTimes(2);
  });

  it("does not re-claim the first account when switching back to it after its claim completed", async () => {
    const onClaimGuestDraft = vi.fn(() => Promise.resolve(undefined));
    const { rerender } = renderDrawer({ authStatus: accountA, onClaimGuestDraft });
    await screen.findByText("引き継ぎが完了しました");
    rerender(openDrawerElement(accountB, onClaimGuestDraft));
    await waitFor(() => { expect(onClaimGuestDraft).toHaveBeenCalledTimes(2); });
    await screen.findByText("引き継ぎが完了しました");
    rerender(openDrawerElement(accountA, onClaimGuestDraft));
    await screen.findByText("引き継ぎが完了しました");
    expect(onClaimGuestDraft).toHaveBeenCalledTimes(2);
  });
});

describe("drawer chrome", () => {
  it("reports close through onOpenChange when the close control is pressed", async () => {
    const onOpenChange = vi.fn();
    renderDrawer({ onOpenChange });
    await screen.findByRole("textbox", { name: "メールアドレス" });
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
