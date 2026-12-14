import type { SessionDirectoryEntry } from "@openducktor/contracts";
import type {
  AgentFileSearchResult,
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
} from "@openducktor/core";

/** A row of the `@` menu: a session of the workspace, a subagent, or a file. */
export type ReferenceMenuItem =
  | { kind: "session"; id: string; entry: SessionDirectoryEntry }
  | {
      kind: "subagent";
      id: string;
      subagent: AgentSubagentReference;
    }
  | {
      kind: "file";
      id: string;
      result: AgentFileSearchResult;
    };

/** The slash commands whose trigger contains the query, in catalog order. */
export const filterSlashCommands = (
  commands: AgentSlashCommand[],
  query: string,
): AgentSlashCommand[] => {
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0) {
    return commands;
  }

  return commands.filter((command) => command.trigger.toLowerCase().includes(normalizedQuery));
};

/** The skills that match the query by name or title, sorted by their label. */
export const filterSkills = (
  skills: AgentSkillReference[],
  query: string,
): AgentSkillReference[] => {
  const normalizedQuery = query.trim().toLowerCase();
  const sortedSkills = skills.toSorted((left, right) => {
    const leftLabel = left.displayName ?? left.title ?? left.name;
    const rightLabel = right.displayName ?? right.title ?? right.name;
    return leftLabel.localeCompare(rightLabel, undefined, { sensitivity: "base" });
  });
  if (normalizedQuery.length === 0) {
    return sortedSkills;
  }

  return sortedSkills.filter((skill) =>
    [skill.name, skill.title, skill.displayName]
      .filter((value): value is string => Boolean(value))
      .some((value) => value.toLowerCase().includes(normalizedQuery)),
  );
};

/** The subagents that match the query by name, label, or description, sorted by label. */
export const filterSubagents = (
  subagents: AgentSubagentReference[],
  query: string,
): AgentSubagentReference[] => {
  const normalizedQuery = query.trim().toLowerCase();
  const sortedSubagents = subagents.toSorted((left, right) => {
    const leftLabel = left.label ?? left.name;
    const rightLabel = right.label ?? right.name;
    return leftLabel.localeCompare(rightLabel, undefined, { sensitivity: "base" });
  });
  if (normalizedQuery.length === 0) {
    return sortedSubagents;
  }

  return sortedSubagents.filter((subagent) =>
    [subagent.name, subagent.label, subagent.description]
      .filter((value): value is string => Boolean(value))
      .some((value) => value.toLowerCase().includes(normalizedQuery)),
  );
};

type RankedReferenceMenuItem = Exclude<ReferenceMenuItem, { kind: "session" }>;

/** The names that rank a reference: the name and label of a subagent, the name and path of a file. */
const referenceNames = (item: RankedReferenceMenuItem): (string | undefined)[] =>
  item.kind === "subagent"
    ? [item.subagent.name, item.subagent.label]
    : [item.result.name, item.result.path];

/** 0 when a name equals the query, 1 when a name starts with it, 2 for any other match. */
const referenceMatchRank = (item: RankedReferenceMenuItem, query: string): number => {
  const names = referenceNames(item)
    .filter((name): name is string => Boolean(name))
    .map((name) => name.toLowerCase());
  if (names.includes(query)) return 0;
  if (names.some((name) => name.startsWith(query))) return 1;
  return 2;
};

/**
 * The `@` menu. Sessions come first, in the order of the directory, which ranks them. Then the
 * references whose name equals the query, those whose name starts with it, and the other matches,
 * such as a match in a subagent description. In each rank, subagents come before the file search
 * results, in their own order.
 */
export const buildReferenceMenuItems = ({
  sessions,
  subagents,
  files,
  query,
}: {
  sessions: readonly SessionDirectoryEntry[];
  subagents: readonly AgentSubagentReference[];
  files: readonly AgentFileSearchResult[];
  query: string;
}): ReferenceMenuItem[] => {
  const references: RankedReferenceMenuItem[] = [
    ...subagents.map((subagent) => ({
      kind: "subagent" as const,
      id: `subagent:${subagent.id}`,
      subagent,
    })),
    ...files.map((result) => ({
      kind: "file" as const,
      id: `file:${result.id}`,
      result,
    })),
  ];
  const normalizedQuery = query.trim().toLowerCase();
  // The sort is stable, so each rank keeps the order above.
  const ranked =
    normalizedQuery.length === 0
      ? references
      : references.toSorted(
          (left, right) =>
            referenceMatchRank(left, normalizedQuery) - referenceMatchRank(right, normalizedQuery),
        );
  return [
    ...sessions.map((entry) => ({
      kind: "session" as const,
      id: `session:${entry.sessionId}`,
      entry,
    })),
    ...ranked,
  ];
};

/** What the `@` menu of a composer can offer. */
export type ReferenceTriggerSupport = {
  supportsFileSearch: boolean;
  supportsSubagentReferences: boolean;
  /** True when the composer has a session mention scope. */
  supportsSessionMentions: boolean;
  /** True when the composer is inside a task or chat and bare `@` can offer same-context sessions. */
  hasSessionMentionContext?: boolean;
};

/**
 * True when `@` and this query can show the menu. A bare `@` opens the menu for files, subagents,
 * or same-context sessions; non-contextual session mentions need at least one character.
 */
export const isReferenceTriggerAvailable = (
  support: ReferenceTriggerSupport,
  query: string,
): boolean =>
  support.supportsFileSearch ||
  support.supportsSubagentReferences ||
  (support.supportsSessionMentions &&
    (query.length > 0 || support.hasSessionMentionContext === true));

/**
 * The failure that the `@` menu shows when it has room for one: a failed file search, then a
 * failed session search, then failed subagents, which the composer can load again.
 */
export const referenceMenuError = (errors: {
  files: string | null;
  sessions: string | null;
  subagents: string | null;
}): { source: "files" | "sessions" | "subagents"; error: string } | null => {
  if (errors.files) return { source: "files", error: errors.files };
  if (errors.sessions) return { source: "sessions", error: errors.sessions };
  if (errors.subagents) return { source: "subagents", error: errors.subagents };
  return null;
};
