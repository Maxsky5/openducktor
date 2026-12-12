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
      void resolveSessionEntry(queryClient, address).then(
        (entry) => {
          if (entry !== null) open(entry);
          else
            report({
              tone: "warning",
              title: SESSION_NOT_AVAILABLE_LABEL,
              description: "The session no longer exists in this workspace.",
            });
        },
        (cause: unknown) =>
          report({
            tone: "error",
            title: "The session did not open.",
            description: errorMessage(cause),
          }),
      );
    },
    [open, queryClient, report],
  );
};
