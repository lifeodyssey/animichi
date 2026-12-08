import { fireEvent, screen } from "@testing-library/react";
import { chatDictFor } from "../../../src/features/chat/i18n";

const ja = chatDictFor("ja");

/** What the visitor does on the chat page in the retry cases. */
export function write(text: string): void {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
}

export function ask(text: string): void {
  write(text);
  fireEvent.click(screen.getByRole("button", { name: ja.send }));
}

export async function press(label: string): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: label }));
}

/** The visitor's own bubbles, in order. */
export function askedBubbles(): string[] {
  return [...document.querySelectorAll(".chat-message--user .chat-bubble")].map((bubble) => bubble.textContent);
}

export function draft(): string {
  return screen.getByRole<HTMLTextAreaElement>("textbox").value;
}
