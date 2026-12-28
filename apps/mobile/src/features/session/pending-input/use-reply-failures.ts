import { useCallback, useState } from "react";
import { type CommandFailure, toCommandFailure } from "@/host-session/command-outcome";

export type ReplyFailures = {
  /** The failure of each request, by request ID. A lost result is `unknown`. */
  byRequestId: ReadonlyMap<string, CommandFailure>;
  /** Keeps the failure of a reply so the request shows it until the next attempt. */
  record: (requestId: string, cause: unknown, failureTitle: string) => void;
  clear: (requestId: string) => void;
};

const EMPTY: ReadonlyMap<string, CommandFailure> = new Map();

/**
 * The reply failures of the pending input of one session. A reply with a lost result shows
 * "Result not confirmed" with the host guidance. Nothing sends it again: the reconnect refetch shows
 * whether the host still waits for the reply, and the user decides.
 */
export function useReplyFailures(): ReplyFailures {
  const [failures, setFailures] = useState<ReadonlyMap<string, CommandFailure>>(EMPTY);
  const record = useCallback((requestId: string, cause: unknown, failureTitle: string) => {
    setFailures((current) =>
      new Map(current).set(requestId, toCommandFailure(cause, failureTitle)),
    );
  }, []);
  const clear = useCallback((requestId: string) => {
    setFailures((current) => {
      if (!current.has(requestId)) return current;
      const next = new Map(current);
      next.delete(requestId);
      return next;
    });
  }, []);
  return { byRequestId: failures, record, clear };
}
