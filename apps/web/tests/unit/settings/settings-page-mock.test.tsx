/**
 * @vitest-environment jsdom
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../../../src/components/settings/SettingsPage";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { MAIN_CONTENT_ID } from "../../../src/lib/MainContent";
import { renderWithLocale, setLanguages } from "../_i18n";

vi.mock("../../../src/lib/auth/mock-mode-flag", () => ({ MOCK_MODE_ENABLED: true }));

beforeEach(() => {
  setLanguages(["en-US"]);
});

afterEach(cleanup);

describe("SettingsPage in dev-mock mode", () => {
  it("renders DevMockSettings inside the MainContent landmark", () => {
    renderWithLocale(
      <SettingsPage auth="anonymous" baseUrl="https://api.example.com" chat={chatDictFor("en")} />,
    );
    const main = screen.getByRole("main");
    expect(main.id).toBe(MAIN_CONTENT_ID);
    expect(main.contains(screen.getByRole("heading", { name: "Dev mock mode" }))).toBe(true);
  });
});
