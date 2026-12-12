import type { SessionAddress } from "@openducktor/contracts";
import { type PropsWithChildren, type ReactElement, useMemo } from "react";
import { type SessionLinks, SessionLinksContext } from "@/rich-content/links/session-links";
import { SessionMentionChip, useOpenSession } from "./session-mention-chip";

const renderChip = (session: SessionAddress, title: string | null) => (
  <SessionMentionChip session={session} title={title} size="compact" />
);

/** Lets rich content show session links as session chips and open them. */
export function SessionLinksProvider({ children }: PropsWithChildren): ReactElement {
  const open = useOpenSession();
  const links = useMemo<SessionLinks>(() => ({ open, renderChip }), [open]);
  return <SessionLinksContext value={links}>{children}</SessionLinksContext>;
}
