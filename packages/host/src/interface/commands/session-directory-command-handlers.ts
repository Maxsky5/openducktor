import {
  type SessionDirectoryEntry,
  type SessionDirectoryListResult,
  sessionDirectoryListInputSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { SessionDirectory } from "../../application/session-directory/session-directory-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseCommandInput } from "./command-inputs";

/**
 * `session_directory_list` searches the sessions of a workspace, or, with `sessionIds`, looks up
 * the entry of each ID. A lookup returns each found entry once and maps every requested ID that
 * has one in `matches`.
 */
export const createSessionDirectoryCommandHandlers = (directory: SessionDirectory) =>
  ({
    session_directory_list: (args) => {
      const { sessionIds, ...search } = parseCommandInput(
        sessionDirectoryListInputSchema,
        args,
        "session_directory_list",
      );
      if (sessionIds === undefined) return directory.search(search);
      return directory.lookup(search.workspaceId, sessionIds, search.includeSideChats).pipe(
        Effect.map(({ entryOf }): SessionDirectoryListResult => {
          const matches: Record<string, string> = {};
          const entries = new Map<string, SessionDirectoryEntry>();
          for (const sessionId of sessionIds) {
            const entry = entryOf(sessionId);
            if (!entry) continue;
            matches[sessionId] = entry.sessionId;
            entries.set(entry.sessionId, entry);
          }
          return { entries: [...entries.values()], nextCursor: null, total: entries.size, matches };
        }),
      );
    },
  }) satisfies HostCommandHandlerDefinitions;
