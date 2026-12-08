import type { ChatRequestOptions, ChatStatus } from "ai";
import { useCallback, useEffect, useState } from "react";
import { isTurnActive } from "./lib/turn-gate";

interface ReadableChat {
  readonly status: ChatStatus;
  readonly resumeStream: (options?: ChatRequestOptions) => Promise<void>;
}

/**
 * The SDK reports a turn being read back as idle until the host answers, and an
 * idle chat takes new questions: the answer being read would then land under the
 * wrong one. Here it counts as active from the moment it is asked for.
 */
export function useTurnReading({ status, resumeStream }: ReadableChat): ReadableChat {
  const [reading, setReading] = useState(false);
  const active = isTurnActive(status);
  useEffect(() => { if (active) setReading(false); }, [active]);
  const readTurn = useCallback((options?: ChatRequestOptions) => {
    setReading(true);
    return resumeStream(options).finally(() => { setReading(false); });
  }, [resumeStream]);
  return { status: reading && !active ? "submitted" : status, resumeStream: readTurn };
}
