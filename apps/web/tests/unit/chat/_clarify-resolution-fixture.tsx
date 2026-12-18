import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect } from "vitest";
import { useClarifyResolution } from "../../../src/features/chat/selection/use-clarify-resolution";
import type { HistoryPage } from "../../../src/features/chat/use-conversation-history";

export function historyPage(pendingClarificationId: number | null): HistoryPage {
  return { entries: [], revision: 1, run: null, pendingClarificationId };
}

export function wrapperOf(client: QueryClient) {
  return function wrapper({ children }: Readonly<{ children: ReactNode }>) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

export function freshClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

export function mountResolution(client: QueryClient, sessionId: string | undefined) {
  return renderHook(() => useClarifyResolution("http://x", sessionId), { wrapper: wrapperOf(client) });
}

export async function resolveAndAwait(view: ReturnType<typeof mountResolution>, id: number): Promise<void> {
  view.result.current.markResolved(id);
  await waitFor(() => { expect(view.result.current.resolvedIds.has(id)).toBe(true); });
}

export function seed(client: QueryClient, sessionId: string, pending: number | null) {
  client.setQueryData(["chat", "history", "http://x", sessionId], historyPage(pending));
}

export function cached(client: QueryClient, sessionId: string): number | null | undefined {
  return client.getQueryData<HistoryPage>(["chat", "history", "http://x", sessionId])?.pendingClarificationId;
}
