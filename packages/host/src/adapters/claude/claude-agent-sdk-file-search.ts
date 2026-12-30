import { normalizePathForComparison } from "../../domain/path-comparison";
import type { WorkspaceFileSearch } from "../file-search/workspace-file-search";
import type { ClaudeSessionStore } from "./claude-agent-sdk-types";

export type ClaudeFileSearchSessionStore = Pick<ClaudeSessionStore, "subscribeClose" | "values">;

export const releaseClaudeFileSearchIfUnused = ({
  fileSearch,
  sessionStore,
  workingDirectory,
}: {
  fileSearch: WorkspaceFileSearch;
  sessionStore: Pick<ClaudeSessionStore, "values">;
  workingDirectory: string;
}): void => {
  const targetKey = normalizePathForComparison(workingDirectory);
  const inUse = [...sessionStore.values()].some(
    (other) => normalizePathForComparison(other.input.workingDirectory) === targetKey,
  );
  if (!inUse) {
    fileSearch.release(workingDirectory);
  }
};

export const trackClaudeFileSearchSessions = ({
  fileSearch,
  sessionStore,
}: {
  fileSearch: WorkspaceFileSearch;
  sessionStore: ClaudeFileSearchSessionStore;
}): (() => void) =>
  sessionStore.subscribeClose((session) => {
    releaseClaudeFileSearchIfUnused({
      fileSearch,
      sessionStore,
      workingDirectory: session.input.workingDirectory,
    });
  });
