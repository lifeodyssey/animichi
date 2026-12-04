import { configure, getConfig } from "@testing-library/react";

/**
 * Testing Library builds a failed query's error text — the message plus a
 * pretty-printed copy of the document it searched — the moment the query fails.
 * `findBy*` and `waitFor` retry a failing `getBy*` every 50 ms and on every DOM
 * change, so a page that is still streaming paid for that copy on each retry,
 * and threw each one away unread once the element appeared. Under CPU
 * contention those retries spent the thread serializing the page instead of
 * letting it render.
 *
 * The error is still built at once, but its text only when it is first read:
 * by the runner reporting a synchronous failure, or by `waitFor` giving up. It
 * is the default's own text, taken from the document as it stands then.
 */
const buildErrorText = getConfig().getElementError;

configure({
  getElementError(message, container) {
    const error = new Error();
    error.name = "TestingLibraryElementError";
    let text: string | undefined;
    Object.defineProperty(error, "message", {
      configurable: true,
      get: () => (text ??= buildErrorText(message, container).message),
    });
    return error;
  },
});
