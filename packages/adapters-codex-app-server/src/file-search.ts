import type { CodexAppServerFuzzyFileSearchResult } from "@openducktor/contracts";
import { type AgentFileSearchResult, detectAgentFileReferenceKind } from "@openducktor/core";
import { basenameForPath, toProjectRelativePath } from "@openducktor/path-support";
import type { CodexAppServerClient } from "./types";

type CodexFileSearchInput = {
  query: string;
  workingDirectory: string;
};

const normalizeReferencePath = (rawPath: string, root: string, index: number): string => {
  const trimmedPath = rawPath.trim();
  if (trimmedPath.length === 0) {
    throw new Error(`Codex fuzzyFileSearch result ${index} has an empty path.`);
  }
  return toProjectRelativePath(trimmedPath, root);
};

const mapCodexFileSearchResult = (
  entry: CodexAppServerFuzzyFileSearchResult,
  index: number,
): AgentFileSearchResult => {
  const path = normalizeReferencePath(entry.path, entry.root, index);
  const fallbackName = basenameForPath(path);
  const name = entry.file_name.trim().length > 0 ? entry.file_name : fallbackName || path;
  return {
    id: path,
    path,
    name,
    kind:
      entry.match_type === "directory"
        ? "directory"
        : detectAgentFileReferenceKind({ filePath: path }),
  };
};

export const searchCodexFiles = async (
  client: CodexAppServerClient,
  input: CodexFileSearchInput,
): Promise<AgentFileSearchResult[]> => {
  const response = await client.fuzzyFileSearch({
    query: input.query,
    roots: [input.workingDirectory],
    cancellationToken: null,
  });
  return response.files.map(mapCodexFileSearchResult);
};
