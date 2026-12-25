/**
 * Whether focus sits in a text-entry control — the moment a phone raises its
 * virtual keyboard. The mobile capsule steps aside while it does, so the
 * keyboard never stacks on top of a floating nav and the composer keeps the
 * whole remaining viewport. Focus events, not viewport arithmetic: the
 * keyboard opens BECAUSE a text field took focus, so the focus edge is the
 * cause itself rather than a resize heuristic that lags it.
 */

import { useEffect, useState } from "react";

/** Input types that raise a virtual keyboard. Buttons, checkboxes, radios,
 * ranges and colour pickers do not. */
const KEYBOARD_INPUT_TYPES: ReadonlySet<string> = new Set(["text", "search", "email", "url", "tel", "password", "number"]);

export function isTextEntry(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return KEYBOARD_INPUT_TYPES.has(target.type);
  return target instanceof HTMLElement && target.closest(EDITABLE_HOST) !== null;
}

/** An element inside an editing host; `contenteditable="false"` opts out. */
const EDITABLE_HOST = '[contenteditable]:not([contenteditable="false"])';

/** Follows focus across the document; returns the unsubscribe. */
function subscribeTextEntryFocus(setFocused: (focused: boolean) => void): () => void {
  const onFocusIn = (event: FocusEvent) => { setFocused(isTextEntry(event.target)); };
  const onFocusOut = (event: FocusEvent) => { setFocused(isTextEntry(event.relatedTarget)); };
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  return () => { document.removeEventListener("focusin", onFocusIn); document.removeEventListener("focusout", onFocusOut); };
}

export function useTextEntryFocused(): boolean {
  const [focused, setFocused] = useState(false);
  useEffect(() => subscribeTextEntryFocus(setFocused), []);
  return focused;
}
