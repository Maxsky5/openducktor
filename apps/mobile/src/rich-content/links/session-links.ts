import type { SessionAddress } from "@openducktor/contracts";
import { createContext, type ReactNode, use } from "react";

/**
 * How rich content shows and opens session links. The session feature provides it at the root of
 * a host connection, so the Markdown and link code does not depend on that feature.
 */
export type SessionLinks = {
  /** Opens the active session of an address. */
  readonly open: (session: SessionAddress) => void;
  /** A session chip with the current name of the session. `title` shows while it loads. */
  readonly renderChip: (session: SessionAddress, title: string | null) => ReactNode;
};

export const SessionLinksContext = createContext<SessionLinks | null>(null);

/** The session links of the current host connection, or null outside one. */
export const useSessionLinks = (): SessionLinks | null => use(SessionLinksContext);
