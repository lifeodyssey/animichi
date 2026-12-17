/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginForm } from "../../../src/features/auth/ui/LoginForm";
import { validateEmail } from "../../../src/features/auth/ui/use-magic-link-form";
import { sendMagicLink } from "../../../src/lib/auth/neon-auth";
import { dictFor } from "../../../src/i18n/dictionaries";
import { renderWithLocale, setLanguages } from "../_i18n";

vi.mock("../../../src/lib/auth/neon-auth", () => ({ sendMagicLink: vi.fn() }));
const send = vi.mocked(sendMagicLink), auth = dictFor("zh").auth;

beforeEach(() => {
  setLanguages(["zh"]);
  send.mockReset();
});
afterEach(cleanup);

type Verdict = "email_required" | "email_invalid" | null;

const ACCEPTED: readonly (readonly [string, string])[] = [
  ["normal address", "user@example.com"],
  ["plus-tagged address", "user+tag@example.com"],
  ["subdomain address", "a@sub.example.com"],
  ["uppercase address", "User@Example.COM"],
  ["leading and trailing whitespace", "  User@Example.com  "],
  ["punycode IDN", "user@xn--r8jz45g.jp"],
];

const REJECTED: readonly (readonly [string, string])[] = [
  ["missing domain label portion", "foo@"],
  ["missing local part", "@bar.com"],
  ["missing top-level domain", "foo@bar"],
  ["space before the domain", "a @bar.com"],
  ["plain text without a delimiter", "plain"],
  ["unicode IDN rejected by the shared zod schema", "user@例え.jp"],
  ["double dot in domain", "user@example..com"],
  ["leading dot in domain", "user@.example.com"],
];

describe("validateEmail", () => {
  it.each([["empty input", ""], ["whitespace-only input", "   "]])(
    "requires an address for %s",
    (_label, input) => {
      expect(validateEmail(input)).toBe<Verdict>("email_required");
    },
  );

  it.each(ACCEPTED)("accepts %s", (_label, input) => {
    expect(validateEmail(input)).toBe<Verdict>(null);
  });

  it.each(REJECTED)("rejects %s", (_label, input) => {
    expect(validateEmail(input)).toBe<Verdict>("email_invalid");
  });
});

function submitEmail(email: string): void {
  renderWithLocale(<LoginForm />);
  fireEvent.change(screen.getByRole("textbox", { name: auth.email_label }), { target: { value: email } });
  fireEvent.submit(screen.getByRole("form", { name: auth.title }));
}

describe("LoginForm email validation", () => {
  it("reaches the sent state with the normalized recipient for a valid address", async () => {
    send.mockResolvedValue("sent");
    submitEmail("  Fan@Example.com  ");
    await screen.findByRole("status");
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ email: "fan@example.com" }));
    expect(screen.getByRole("heading", { name: auth.sent_title })).toBeTruthy();
    expect(screen.getByText("fan@example.com")).toBeTruthy();
  });

  it("renders the validation error and never calls the transport for a malformed address", () => {
    submitEmail("foo@");
    expect(screen.getByRole("alert").textContent).toBe(auth.email_invalid);
    expect(screen.getByRole("textbox").getAttribute("aria-invalid")).toBe("true");
    expect(send).not.toHaveBeenCalled();
  });
});
