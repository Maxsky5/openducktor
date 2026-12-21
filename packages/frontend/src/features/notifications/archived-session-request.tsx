import type { ActiveWorkspace } from "@openducktor/frontend-core/types/session-slices";
import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

/** A request of a **Session archived** notification: Archived sessions on one session. */
export type ArchivedSessionRequest = { workspace: ActiveWorkspace; sessionId: string };

type ArchivedSessionRequests = {
  request: ArchivedSessionRequest | null;
  open(request: ArchivedSessionRequest): void;
  /** The workspace dialogs call it when they open the dialog of the request. */
  clear(): void;
};

const ArchivedSessionRequestsContext = createContext<ArchivedSessionRequests | null>(null);

/**
 * Carries the request from the notification navigator to the workspace dialogs. The request does
 * not change the address, so the page keeps the workspace that the navigator selected.
 */
export function ArchivedSessionRequestsProvider({ children }: PropsWithChildren): ReactElement {
  const [request, setRequest] = useState<ArchivedSessionRequest | null>(null);
  const clear = useCallback(() => setRequest(null), []);
  const value = useMemo(() => ({ request, open: setRequest, clear }), [request, clear]);
  return <ArchivedSessionRequestsContext value={value}>{children}</ArchivedSessionRequestsContext>;
}

export function useArchivedSessionRequests(): ArchivedSessionRequests {
  const requests = useContext(ArchivedSessionRequestsContext);
  if (!requests)
    throw new Error("useArchivedSessionRequests needs an ArchivedSessionRequestsProvider.");
  return requests;
}
