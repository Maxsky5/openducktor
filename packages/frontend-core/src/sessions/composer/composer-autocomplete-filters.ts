import type { AgentChatComposerDraftEdit } from "../../drafts/agent-chat-composer-draft";
import type { ModelMenuItem } from "./model-mentions";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import type {
  AgentFileSearchResult,
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
} from "@openducktor/core";
import { sessionDirectoryMenuItem } from "../session-directory-presentation";

/** A session, model, subagent or file in the `@` menu. */
export type ReferenceMenuItem =
  | ModelMenuItem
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

export function referenceDraftEdit(
  item: ReferenceMenuItem,
  range: { textSegmentId: string; rangeStart: number; rangeEnd: number },
): AgentChatComposerDraftEdit {
  switch (item.kind) {
    case "model":
      return { ...range, type: "insert_model_mention", target: item.target };
    case "file":
      return { ...range, type: "insert_file_reference", file: item.result };
    case "session":
      return {
        ...range,
        type: "insert_session_mention",
        session: item.entry.address,
        label: item.entry.displayName,
      };
    case "subagent":
      return { ...range, type: "insert_subagent_reference", subagent: item.subagent };
  }
}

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

const normalizeMatchText = (value: string): string =>
  value
    .normalize("NFD")
    .replace(/\p{Mn}+/gu, "")
    .toLowerCase();

const fileStem = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
};

const directTextRank = (names: readonly string[], query: string): 1 | 2 | 3 | 4 => {
  if (names.includes(query)) return 1;
  if (names.some((name) => name.startsWith(query))) return 2;
  if (names.some((name) => name.includes(query))) return 3;
  return 4;
};

const sessionPrimaryNames = (entry: SessionDirectoryEntry): string[] => {
  const menu = sessionDirectoryMenuItem(entry);
  const raw = entry.inCurrentContext
    ? [menu.title, entry.roleLabel, entry.displayName, entry.taskId]
    : [menu.title, entry.taskId];
  return raw.filter((value): value is string => Boolean(value)).map(normalizeMatchText);
};

/**
 * Cross-type relevance rank for a typed `@` query:
 * - 0: direct match in the current task or chat family (`inCurrentContext`)
 * - 1: exact name, filename, stem, or task ID match
 * - 2: prefix match on name, filename, or title
 * - 3: substring match on primary name, path, or title
 * - 4: secondary-field or fuzzy-only match
 */
const referenceItemRank = (item: ReferenceMenuItem, query: string): number => {
  if (item.kind === "session") {
    const names = sessionPrimaryNames(item.entry);
    const rank = directTextRank(names, query);
    if (item.entry.inCurrentContext && rank < 4) return 0;
    return rank;
  }
  if (item.kind === "subagent") {
    const names = [item.subagent.name, item.subagent.label]
      .filter((name): name is string => Boolean(name))
      .map(normalizeMatchText);
    return directTextRank(names, query);
  }
  if (item.kind === "model") {
    const names = [item.label, item.target.modelId].map(normalizeMatchText);
    const separator = query.lastIndexOf(":");
    // A literal model ID can contain a colon. Otherwise the suffix selects a runtime or profile.
    const term = separator < 0 || names.includes(query) ? query : query.slice(0, separator);
    return directTextRank(names, term);
  }
  const name = normalizeMatchText(item.result.name);
  const path = normalizeMatchText(item.result.path);
  return directTextRank([name, fileStem(name), path], query);
};

/**
 * The `@` menu.
 * - Bare `@` lists current-context sessions first, then subagents, then files.
 * - Typed `@query` pins direct current-task/chat matches first, then ranks subagents, models, files, and
 *   other sessions together by text match quality (exact, prefix, substring, then secondary/fuzzy)
 *   so weak or distant session hits never bury an exact file or subagent match.
 */
export const buildReferenceMenuItems = ({
  sessions,
  models = [],
  subagents,
  files,
  query,
}: {
  sessions: readonly SessionDirectoryEntry[];
  models?: readonly ModelMenuItem[];
  subagents: readonly AgentSubagentReference[];
  files: readonly AgentFileSearchResult[];
  query: string;
}): ReferenceMenuItem[] => {
  const sessionItems: ReferenceMenuItem[] = sessions.map((entry) => ({
    kind: "session" as const,
    id: `session:${entry.sessionId}`,
    entry,
  }));
  const subagentItems: ReferenceMenuItem[] = subagents.map((subagent) => ({
    kind: "subagent" as const,
    id: `subagent:${subagent.id}`,
    subagent,
  }));
  const fileItems: ReferenceMenuItem[] = files.map((result) => ({
    kind: "file" as const,
    id: `file:${result.id}`,
    result,
  }));

  const normalizedQuery = normalizeMatchText(query.trim());
  if (normalizedQuery.length === 0) {
    return [...sessionItems, ...subagentItems, ...fileItems];
  }

  // Keep the order within each source when matches have the same rank.
  const combined = [...subagentItems, ...models, ...fileItems, ...sessionItems];
  return combined.toSorted(
    (left, right) =>
      referenceItemRank(left, normalizedQuery) - referenceItemRank(right, normalizedQuery),
  );
};

/** What the `@` menu of a composer can offer. */
export type ReferenceTriggerSupport = {
  supportsFileSearch: boolean;
  supportsSubagentReferences: boolean;
  /** The composer can search session links or model targets. */
  supportsSessionOrModelMentions: boolean;
  /** True when the composer is inside a task or chat and bare `@` can offer same-context sessions. */
  hasSessionMentionContext?: boolean;
};

/**
 * True when `@` and this query can show the menu. A bare `@` opens the menu for files, subagents,
 * or same-context sessions. Other sessions and models need at least one character.
 */
export const isReferenceTriggerAvailable = (
  support: ReferenceTriggerSupport,
  query: string,
): boolean =>
  support.supportsFileSearch ||
  support.supportsSubagentReferences ||
  (support.supportsSessionOrModelMentions &&
    (query.length > 0 || support.hasSessionMentionContext === true));

/**
 * The failure that the `@` menu shows when it has room for one: a failed file search, then a
 * failed session search, then failed subagents or model catalogs.
 */
export const referenceMenuError = (errors: {
  files: string | null;
  sessions: string | null;
  subagents: string | null;
  models: string | null;
}): { source: "files" | "sessions" | "subagents" | "models"; error: string } | null => {
  if (errors.files) return { source: "files", error: errors.files };
  if (errors.sessions) return { source: "sessions", error: errors.sessions };
  if (errors.subagents) return { source: "subagents", error: errors.subagents };
  if (errors.models) return { source: "models", error: errors.models };
  return null;
};

type ReferenceSectionItem =
  | {
      readonly kind: "session";
      readonly entry: Pick<SessionDirectoryEntry, "kind" | "inCurrentContext">;
    }
  | { readonly kind: "subagent" | "model" | "file" };

const tailSectionLabel = (tail: readonly ReferenceSectionItem[]): string => {
  const firstKind = tail[0]?.kind;
  if (firstKind && tail.every((item) => item.kind === firstKind)) {
    if (firstKind === "subagent") return "Subagents";
    if (firstKind === "model") return "Models";
    if (firstKind === "file") return "Files";
    return "Other sessions";
  }
  return "Other matches";
};

/**
 * Labels the leading current-task/current-chat section (`This task` / `This chat`) and the
 * section that follows it (`Subagents`, `Models`, `Files`, `Other sessions`, or `Other matches`).
 * Returns an empty map when no current-context sessions lead the list so relevance-ranked results
 * render directly without artificial category walls.
 */
export const referenceMenuSectionHeaders = (
  items: readonly ReferenceSectionItem[],
): ReadonlyMap<number, string> => {
  const headers = new Map<number, string>();
  let leadCount = 0;
  while (leadCount < items.length) {
    const item = items[leadCount];
    if (item?.kind !== "session" || !item.entry.inCurrentContext) break;
    leadCount += 1;
  }
  if (leadCount === 0) return headers;

  const first = items[0];
  if (first?.kind === "session") {
    headers.set(0, first.entry.kind === "task" ? "This task" : "This chat");
  }
  if (leadCount < items.length) {
    headers.set(leadCount, tailSectionLabel(items.slice(leadCount)));
  }
  return headers;
};
