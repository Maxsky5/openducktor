import {
  formatSessionId,
  parseSessionId,
  type SessionDirectoryEntry,
  type SessionKey,
} from "@openducktor/contracts";
import { worktreeBranchQueryOptions } from "@openducktor/frontend-core/queries/git";
import { sessionEntryQueryOptions } from "@openducktor/frontend-core/queries/session-directory";
import { workspaceListQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type ReactElement, useEffect, useState } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { SessionHoverCardBody } from "./agent-chat-session-hover-card";

/** The pointer rests this long on a session chip before its card opens. */
const SESSION_CARD_OPEN_DELAY_MS = 500;

/** The card stays this long after the pointer leaves, so the pointer can move onto it. */
const SESSION_CARD_CLOSE_DELAY_MS = 100;

const WORKSPACE_ATTRIBUTE = "data-session-card-workspace" as const;
const SESSION_ATTRIBUTE = "data-session-card-session" as const;

/** The attributes that let a session chip open the card of its session. */
export const sessionCardAttributes = (address: SessionKey) => ({
  [WORKSPACE_ATTRIBUTE]: address.workspaceId,
  [SESSION_ATTRIBUTE]: formatSessionId(address),
});

const readChip = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>(`[${SESSION_ATTRIBUTE}]`) : null;

const readChipSession = (chip: HTMLElement): SessionKey | null => {
  const workspaceId = chip.getAttribute(WORKSPACE_ATTRIBUTE);
  const session = parseSessionId(chip.getAttribute(SESSION_ATTRIBUTE) ?? "");
  return workspaceId && session ? { ...session, workspaceId } : null;
};

type OpenCard = { anchor: HTMLElement; entry: SessionDirectoryEntry; branch: string | null };

/** Reads the facts of a session card: the entry that the chip loaded, and the branch of its folder. */
const readCard = async (
  queryClient: QueryClient,
  chip: HTMLElement,
  key: SessionKey,
): Promise<OpenCard | null> => {
  const entry = await queryClient.fetchQuery(sessionEntryQueryOptions(queryClient, key));
  if (!entry) return null;
  const workspaces = await queryClient.fetchQuery(workspaceListQueryOptions());
  const repoPath =
    workspaces.find(({ workspaceId }) => workspaceId === key.workspaceId)?.repoPath ?? null;
  if (repoPath === null) return { anchor: chip, entry, branch: null };
  const branch = await queryClient.fetchQuery(
    worktreeBranchQueryOptions(repoPath, entry.workingDirectory),
  );
  return { anchor: chip, entry, branch: branch.name ?? null };
};

/**
 * Listens to the pointer over session chips of the document. It opens the card of a chip when the
 * pointer rested on it for the open delay and its facts are read, and closes the card a moment
 * after the pointer leaves the chip or the card. It returns the function that stops listening.
 */
/** The listener of the session cards: it stops, or keeps the open card while the pointer is on it. */
type SessionCardListener = { stop: () => void; keepOpen: () => void; closeSoon: () => void };

const listenForSessionCards = (
  queryClient: QueryClient,
  setCard: (card: OpenCard | null) => void,
): SessionCardListener => {
  let hovered: HTMLElement | null = null;
  let openTimer: ReturnType<typeof setTimeout> | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelOpen = (): void => {
    if (openTimer !== null) clearTimeout(openTimer);
    openTimer = null;
    hovered = null;
  };
  const keepOpen = (): void => {
    if (closeTimer !== null) clearTimeout(closeTimer);
    closeTimer = null;
  };
  const closeSoon = (): void => {
    keepOpen();
    closeTimer = setTimeout(() => setCard(null), SESSION_CARD_CLOSE_DELAY_MS);
  };
  const onPointerOver = (event: PointerEvent): void => {
    if (event.pointerType === "touch") return;
    const chip = readChip(event.target);
    if (!chip) return;
    keepOpen();
    if (hovered === chip) return;
    cancelOpen();
    const key = readChipSession(chip);
    if (!key) return;
    hovered = chip;
    const delay = new Promise<void>((resolve) => {
      openTimer = setTimeout(resolve, SESSION_CARD_OPEN_DELAY_MS);
    });
    void Promise.all([readCard(queryClient, chip, key), delay]).then(
      ([next]) => {
        if (hovered === chip && next) setCard(next);
      },
      (cause: unknown) => {
        // The chip shows its own read failure; the card only stays closed.
        console.error("The session card could not read the session.", cause);
      },
    );
  };
  const onPointerOut = (event: PointerEvent): void => {
    const chip = readChip(event.target);
    if (!chip || readChip(event.relatedTarget) === chip) return;
    cancelOpen();
    closeSoon();
  };
  document.addEventListener("pointerover", onPointerOver);
  document.addEventListener("pointerout", onPointerOut);
  return {
    stop: () => {
      document.removeEventListener("pointerover", onPointerOver);
      document.removeEventListener("pointerout", onPointerOut);
      cancelOpen();
      keepOpen();
    },
    keepOpen,
    closeSoon,
  };
};

/**
 * The card of the session chip that the pointer rests on, for every session chip of the app: one
 * listener and one popover, so a chip costs no more than its button. The card reads the session
 * entry, which the chip already loaded, and the branch of the session folder while the pointer
 * rests. It opens when the delay ends and both reads are done, so every fact shows at once.
 */
export function SessionChipCardHost(): ReactElement | null {
  const queryClient = useQueryClient();
  const [card, setCard] = useState<OpenCard | null>(null);
  const [listener, setListener] = useState<SessionCardListener | null>(null);
  useEffect(() => {
    const next = listenForSessionCards(queryClient, setCard);
    setListener(next);
    return next.stop;
  }, [queryClient]);

  if (!card) return null;
  return (
    <Popover open onOpenChange={(open) => !open && setCard(null)}>
      <PopoverAnchor virtualRef={{ current: card.anchor }} />
      <PopoverContent
        side="top"
        align="center"
        className="w-[22rem] overflow-hidden p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onPointerEnter={listener?.keepOpen}
        onPointerLeave={listener?.closeSoon}
      >
        <SessionHoverCardBody entry={card.entry} branch={card.branch} />
      </PopoverContent>
    </Popover>
  );
}
