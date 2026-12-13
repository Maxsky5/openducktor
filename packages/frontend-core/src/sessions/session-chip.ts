import type { SessionDirectoryEntry, SessionKey } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { errorMessage } from "../lib/errors";
import { resolveSessionEntry } from "../queries/session-directory";
import { SESSION_NOT_AVAILABLE_LABEL } from "./session-directory-presentation";

/** Why a session did not open, as each client shows it in its own notice. */
export type SessionOpenFailure = {
  tone: "warning" | "error";
  title: string;
  description: string;
};

function openResolvedEntry(
  lookup: Promise<SessionDirectoryEntry | null>,
  open: (entry: SessionDirectoryEntry) => void,
  report: (failure: SessionOpenFailure) => void,
  target: "session" | "parent",
) {
  void lookup.then(
    (entry) => {
      if (entry !== null) open(entry);
      else
        report({
          tone: "warning",
          title: SESSION_NOT_AVAILABLE_LABEL,
          description:
            target === "parent"
              ? "The parent session is no longer available."
              : "The session no longer exists in this workspace.",
        });
    },
    (cause: unknown) =>
      report({
        tone: "error",
        title: target === "parent" ? "The side chat did not open." : "The session did not open.",
        description: errorMessage(cause),
      }),
  );
}

/** Resolve the current parent after a handoff, even if the child uses another runtime. */
export const useOpenSessionEntryTarget = (
  navigate: (root: SessionDirectoryEntry, sideChatId?: string) => void,
  report: (failure: SessionOpenFailure) => void,
) => {
  const client = useQueryClient();
  return useCallback(
    (entry: SessionDirectoryEntry) => {
      if (!entry.sideChat) return navigate(entry);
      const { parent, id } = entry.sideChat;
      openResolvedEntry(
        resolveSessionEntry(client, parent),
        (root) => navigate(root, id),
        report,
        "parent",
      );
    },
    [client, navigate, report],
  );
};

/**
 * Opens the active session of an address or a session key: it reads the directory entry, then `open` navigates to
 * it. A session that no longer exists, or a failed read, goes to `report`.
 */
export const useOpenSessionAddress = (
  open: (entry: SessionDirectoryEntry) => void,
  report: (failure: SessionOpenFailure) => void,
): ((address: SessionKey) => void) => {
  const queryClient = useQueryClient();
  return useCallback(
    (address) => {
      openResolvedEntry(resolveSessionEntry(queryClient, address), open, report, "session");
    },
    [open, queryClient, report],
  );
};
