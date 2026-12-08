/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { useDocumentLang } from "../../src/i18n/document-lang";

afterEach(() => {
  cleanup();
  document.documentElement.lang = "";
});

function Spoken() {
  return <output>{useDocumentLang("ja")}</output>;
}

describe("useDocumentLang", () => {
  it("follows the language the page puts the document in", async () => {
    document.documentElement.lang = "ja";
    render(<Spoken />);
    document.documentElement.lang = "zh";
    expect(await screen.findByText("zh")).toBeTruthy();
  });

  it("keeps the served language on the server and while the document names none we speak", () => {
    expect(renderToString(<Spoken />)).toContain("ja");
    document.documentElement.lang = "fr";
    render(<Spoken />);
    expect(screen.getByText("ja")).toBeTruthy();
  });

  it("stops following once it is gone", async () => {
    const { unmount } = render(<Spoken />);
    unmount();
    document.documentElement.lang = "zh";
    await Promise.resolve();
    expect(screen.queryByText("zh")).toBeNull();
  });
});
