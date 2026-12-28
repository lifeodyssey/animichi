type Branch<T> = Readonly<{
  server: (serverFn: T) => Readonly<{ client: (clientFn: T) => T }>;
}>;

export function createIsomorphicFn<T extends (...args: never[]) => unknown>(): Branch<T> {
  return { server: () => ({ client: (clientFn) => clientFn }) };
}

function rejectServerCall(): never {
  throw new Error("Cannot call a server-only function in Storybook");
}

// Preserve the supplied function's exact type while blocking both ways to invoke it.
export const createServerOnlyFn: typeof import("@tanstack/react-start").createServerOnlyFn = (fn) =>
  new Proxy(fn, { apply: rejectServerCall, construct: rejectServerCall });

export const getRequestHeader: typeof import("@tanstack/react-start/server").getRequestHeader = () => undefined;

export function getRequestUrl(): URL {
  return new URL(window.location.href);
}
