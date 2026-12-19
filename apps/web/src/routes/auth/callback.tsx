import { QueryClientContext } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useContext } from "react";
import { AuthCallback } from "../../components/auth/AuthCallback";
import { returnTargetNamesSession } from "../../features/chat/ChatReturnTarget";
import { LocaleProvider } from "../../i18n/LocaleProvider";
import { carriesSetupIntent, sanitizeReturnTarget } from "../../lib/auth/return-target";
import { armSaveFailureNotice } from "../../lib/auth/save-failure-notice";

/**
 * `next` rides the magic-link callback URL because the link may open in a
 * fresh tab (#284 Task 8): the callback URL is the only carrier the BYOK
 * setup intent survives in. It is caller-influenceable, so it passes the T14
 * open-redirect guard twice — once at search parse, once again at navigate —
 * and anything that is not a same-origin relative path collapses to `/`,
 * which is exactly today's behaviour for a link with no `next` at all.
 */
interface CallbackSearch {
  readonly next?: string;
  readonly neon_auth_session_verifier?: string;
}

function searchString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseCallbackSearch(input: Record<string, unknown>): CallbackSearch {
  const next = sanitizeReturnTarget(input.next);
  const verifier = searchString(input.neon_auth_session_verifier);
  return {
    ...(next === "/" ? {} : { next }),
    ...(verifier === undefined ? {} : { neon_auth_session_verifier: verifier }),
  };
}

export const Route = createFileRoute("/auth/callback")({
  validateSearch: parseCallbackSearch,
  component: AuthCallbackRoute,
});

function useGoToTarget(next: string | undefined): (notice?: "save-failed") => void {
  const navigate = useNavigate();
  const queryClient = useContext(QueryClientContext);
  const target = sanitizeReturnTarget(next);
  return useCallback((notice) => {
    queryClient?.clear();
    if (notice === "save-failed") armSaveFailureNotice();
    void navigate({ href: target });
  }, [navigate, queryClient, target]);
}

function AuthCallbackRoute() {
  const { next } = Route.useSearch();
  const props = { hasReturnIntent: carriesSetupIntent(next), expectsAdoption: returnTargetNamesSession(next) };
  return (
    <LocaleProvider>
      <AuthCallback onDone={useGoToTarget(next)} {...props} />
    </LocaleProvider>
  );
}
