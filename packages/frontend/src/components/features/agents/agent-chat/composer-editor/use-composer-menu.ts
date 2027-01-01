import type { PullRequestSearchItem } from "@openducktor/contracts";
import type { AgentSkillReference, AgentSlashCommand } from "@openducktor/core";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerDraftEdit,
  type AgentChatComposerFocusTarget,
  readFileTriggerMatchForDraft,
  readPullRequestTriggerMatchForDraft,
  readSkillTriggerMatchForDraft,
  readSlashTriggerMatchForDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  buildReferenceMenuItems,
  filterSkills,
  filterSlashCommands,
  filterSubagents,
  isReferenceTriggerAvailable,
  referenceDraftEdit,
  type ReferenceMenuItem,
} from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import { useModelMentionResults } from "@openducktor/frontend-core/sessions/composer/model-mentions";
import {
  PULL_REQUEST_PICKER_TEXT,
  type PullRequestPickerState,
} from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import { useSessionMentionResults } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { usePullRequestPicker } from "@openducktor/frontend-core/sessions/composer/use-pull-request-picker";
import { useStableMenuRows } from "@openducktor/frontend-core/sessions/composer/use-stable-menu-rows";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ComposerCatalog } from "./composer-catalog";
import { useFileSearchResults } from "./use-file-search-results";

/** The rows of the open menu, by the kind of thing that it inserts. */
type ComposerMenuRows =
  | { kind: "pull_request"; items: PullRequestSearchItem[]; picker: PullRequestPickerState }
  | { kind: "reference"; items: ReferenceMenuItem[] }
  | { kind: "slash"; items: AgentSlashCommand[] }
  | { kind: "skill"; items: AgentSkillReference[] };

type ComposerMenuKind = ComposerMenuRows["kind"];

type ComposerMenuError = { message: string; retry: (() => void) | null };

/** What the menu tells next to its rows. */
export type ComposerMenuStatus = {
  /** False while a first read runs that is fast in most cases, so the menu does not flash. */
  isVisible: boolean;
  /** What the menu reads now, such as `Searching files`, or null. */
  loading: string | null;
  /** More rows load after the shown rows. */
  loadsLateRows: boolean;
  errors: readonly ComposerMenuError[];
  /** The title of a menu that found nothing, or null. */
  empty: string | null;
};

/** The one open menu of the editor. */
export type ComposerMenu = ComposerMenuRows & {
  /** Names the open menu with its query. */
  key: string;
  activeIndex: number;
  status: ComposerMenuStatus;
};

export type ComposerMenuController = {
  menu: ComposerMenu | null;
  /** Opens, updates, or closes the menu for the text before the caret. */
  sync: (draft: AgentChatComposerDraft, caret: AgentChatComposerFocusTarget | null) => void;
  /** Moves the active row. Returns false when the menu has no row. */
  move: (direction: 1 | -1) => boolean;
  close: () => void;
  /** Closes the menu at the request of the user. */
  dismiss: () => void;
  /** The draft edit that inserts a row in place of its trigger text. */
  editFor: (index: number) => AgentChatComposerDraftEdit | null;
};

/** The DOM ID of a row, which the editor names as its active descendant. */
export const composerMenuOptionId = (listboxId: string, index: number): string =>
  `${listboxId}-option-${index}`;

/** The text that opened the menu, such as `/fix`, and its place in the draft. */
type ComposerMenuTrigger = {
  kind: ComposerMenuKind;
  textSegmentId: string;
  query: string;
  rangeStart: number;
  rangeEnd: number;
};

const TRIGGER_READERS = [
  ["pull_request", readPullRequestTriggerMatchForDraft],
  ["reference", readFileTriggerMatchForDraft],
  ["slash", readSlashTriggerMatchForDraft],
  ["skill", readSkillTriggerMatchForDraft],
] as const;

const isTriggerAvailable = (
  kind: ComposerMenuKind,
  query: string,
  { support, slashCommands, pullRequestSource, sessionMentionScope }: ComposerCatalog,
): boolean => {
  switch (kind) {
    case "pull_request":
      return pullRequestSource !== null;
    case "slash":
      return slashCommands.supportsSlashCommands;
    case "skill":
      return support.supportsSkillReferences;
    case "reference":
      return isReferenceTriggerAvailable(
        {
          supportsFileSearch: support.supportsFileSearch,
          supportsSubagentReferences: support.supportsSubagentReferences,
          supportsSessionOrModelMentions: sessionMentionScope !== null,
          hasSessionMentionContext: sessionMentionScope?.directory?.context != null,
        },
        query,
      );
  }
};

const readTrigger = (
  catalog: ComposerCatalog,
  draft: AgentChatComposerDraft,
  { segmentId, offset }: AgentChatComposerFocusTarget,
): ComposerMenuTrigger | null => {
  for (const [kind, read] of TRIGGER_READERS) {
    const match = read(draft, segmentId, offset);
    if (match && isTriggerAvailable(kind, match.query, catalog))
      return { kind, textSegmentId: segmentId, ...match };
  }
  return null;
};

/** The same kind of trigger at the same place. Its query can differ. */
const isSamePlace = (left: ComposerMenuTrigger | null, right: ComposerMenuTrigger): boolean =>
  left?.kind === right.kind &&
  left.textSegmentId === right.textSegmentId &&
  left.rangeStart === right.rangeStart;

const toErrors = (
  ...reads: { error: string | null; retry: (() => void) | null }[]
): ComposerMenuError[] =>
  reads.flatMap(({ error, retry }) => (error ? [{ message: error, retry }] : []));

/** The status of a menu whose rows are in the runtime catalog, such as the slash commands. */
const catalogStatus = ({
  rowName,
  itemCount,
  error,
  isLoading,
  isMcpPromptsLoading,
  retry,
}: {
  rowName: "slash commands" | "skills";
  itemCount: number;
  error: string | null;
  isLoading: boolean;
  isMcpPromptsLoading: boolean;
  retry: (() => void) | null;
}): ComposerMenuStatus => {
  const loading = isLoading ? `Loading ${rowName}` : null;
  return {
    isVisible: true,
    loading: isMcpPromptsLoading ? "Loading MCP prompts" : loading,
    loadsLateRows: isMcpPromptsLoading,
    errors: toErrors({ error, retry }),
    empty: itemCount === 0 && !isLoading && !error ? `No ${rowName} found.` : null,
  };
};

type ReadRows = ComposerMenuRows & { status: ComposerMenuStatus };

const pullRequestRows = (picker: PullRequestPickerState): ReadRows => ({
  kind: "pull_request",
  items: picker.kind === "results" ? picker.items : [],
  picker,
  status: {
    isVisible: picker.kind !== "pending",
    loading: picker.kind === "loading" ? PULL_REQUEST_PICKER_TEXT.loading : null,
    loadsLateRows: false,
    errors: [],
    empty: null,
  },
});

/** The rows of the `/` menu. `key` names the open menu, and a null query closes it. */
const useSlashRows = (
  query: string | null,
  key: string | null,
  { slashCommands: catalog }: ComposerCatalog,
): ReadRows => {
  const matching = useMemo(
    () => (query === null ? [] : filterSlashCommands(catalog.slashCommands, query)),
    [catalog.slashCommands, query],
  );
  const items = useStableMenuRows(matching, query === null ? null : key);
  return {
    kind: "slash",
    items,
    status: catalogStatus({
      rowName: "slash commands",
      itemCount: items.length,
      error: catalog.slashCommandsError,
      isLoading: catalog.isSlashCommandsLoading,
      isMcpPromptsLoading: catalog.isMcpPromptsLoading,
      retry: catalog.retrySlashCommands,
    }),
  };
};

/** The rows of the `$` menu. `key` names the open menu, and a null query closes it. */
const useSkillRows = (
  query: string | null,
  key: string | null,
  { skills: catalog, slashCommands }: ComposerCatalog,
): ReadRows => {
  const matching = useMemo(
    () => (query === null ? [] : filterSkills(catalog.skills, query)),
    [catalog.skills, query],
  );
  const items = useStableMenuRows(matching, query === null ? null : key);
  return {
    kind: "skill",
    items,
    status: catalogStatus({
      rowName: "skills",
      itemCount: items.length,
      error: catalog.skillsError,
      isLoading: catalog.isSkillsLoading,
      isMcpPromptsLoading: slashCommands.isMcpPromptsLoading,
      retry: catalog.retrySkills,
    }),
  };
};

/** The rows and the status of the `@` menu, which joins the reads of four sources. */
const useReferenceRows = (
  query: string | null,
  { support, subagents, searchFiles, sessionMentionScope }: ComposerCatalog,
): ReadRows => {
  const files = useFileSearchResults(support.supportsFileSearch ? query : null, searchFiles);
  const sessions = useSessionMentionResults(sessionMentionScope, query);
  const models = useModelMentionResults(sessionMentionScope, query);
  const matchingSubagents = useMemo(
    () =>
      query === null || !support.supportsSubagentReferences
        ? []
        : filterSubagents(subagents.subagents, query),
    [query, subagents.subagents, support.supportsSubagentReferences],
  );
  const items = useMemo(
    () =>
      query === null
        ? []
        : buildReferenceMenuItems({
            sessions: sessions.entries,
            models: models.items,
            subagents: matchingSubagents,
            files: files.files,
            query,
          }),
    [files.files, matchingSubagents, models.items, query, sessions.entries],
  );

  return {
    kind: "reference",
    items,
    status: referenceStatus({
      hasItems: items.length > 0,
      files,
      sessions,
      models,
      subagents,
      offersOnlyFiles:
        !support.supportsSubagentReferences && !(query && sessionMentionScope !== null),
    }),
  };
};

const referenceStatus = ({
  hasItems,
  files,
  sessions,
  models,
  subagents,
  offersOnlyFiles,
}: {
  hasItems: boolean;
  files: ReturnType<typeof useFileSearchResults>;
  sessions: ReturnType<typeof useSessionMentionResults>;
  models: ReturnType<typeof useModelMentionResults>;
  subagents: ComposerCatalog["subagents"];
  offersOnlyFiles: boolean;
}): ComposerMenuStatus => {
  let loading: string | null = null;
  if (!hasItems && files.isSlow) loading = "Searching files";
  if (!hasItems && subagents.isSubagentsLoading) loading = "Loading subagents";
  const errors = toErrors(
    { error: subagents.subagentsError, retry: subagents.retrySubagents },
    { error: sessions.error, retry: null },
    { error: files.error, retry: null },
    { error: models.error, retry: models.retry ?? null },
  );
  const tellsSomething = loading !== null || errors.length > 0 || models.isLoading;
  const isPending = files.isPending || sessions.isPending;
  const isEmpty = !hasItems && !tellsSomething && !isPending;
  const emptyTitle = offersOnlyFiles ? "No files found." : "No references found.";
  return {
    isVisible: hasItems || tellsSomething || isEmpty,
    loading,
    loadsLateRows: false,
    errors,
    empty: isEmpty ? (models.notice ?? emptyTitle) : null,
  };
};

const rowEdit = (
  rows: ComposerMenuRows,
  index: number,
  { textSegmentId, rangeStart, rangeEnd }: ComposerMenuTrigger,
): AgentChatComposerDraftEdit | null => {
  const range = { textSegmentId, rangeStart, rangeEnd };
  switch (rows.kind) {
    case "slash": {
      const command = rows.items[index];
      return command ? { ...range, type: "insert_slash_command", command } : null;
    }
    case "skill": {
      const skill = rows.items[index];
      return skill ? { ...range, type: "insert_skill_reference", skill } : null;
    }
    case "reference": {
      const item = rows.items[index];
      return item ? referenceDraftEdit(item, range) : null;
    }
    case "pull_request": {
      const item = rows.items[index];
      if (!item) return null;
      const { number, title, url } = item;
      return {
        ...range,
        type: "insert_pull_request_reference",
        pullRequest: { number, title, url },
      };
    }
  }
};

/** Finds the rows of the menu that the text before the caret opens. At most one menu is open. */
export const useComposerMenu = (
  catalog: ComposerCatalog,
  disabled: boolean,
): ComposerMenuController => {
  const [storedTrigger, setTrigger] = useState<ComposerMenuTrigger | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  // The `#` text that the user closed with Escape. It stays closed while the caret stays in it.
  const dismissedRef = useRef<ComposerMenuTrigger | null>(null);
  const trigger =
    storedTrigger &&
    !disabled &&
    isTriggerAvailable(storedTrigger.kind, storedTrigger.query, catalog)
      ? storedTrigger
      : null;
  // A menu that lost its support does not come back with it.
  if (storedTrigger && !trigger) setTrigger(null);
  const key =
    trigger &&
    JSON.stringify([trigger.kind, trigger.textSegmentId, trigger.rangeStart, trigger.query]);
  const queryOf = (kind: ComposerMenuKind): string | null =>
    trigger?.kind === kind ? trigger.query : null;

  const { pullRequestSource, refreshCatalogIfStale } = catalog;
  const slashRows = useSlashRows(queryOf("slash"), key, catalog);
  const skillRows = useSkillRows(queryOf("skill"), key, catalog);
  const referenceRows = useReferenceRows(queryOf("reference"), catalog);
  const picker = usePullRequestPicker(pullRequestSource, queryOf("pull_request"));

  const readRows = (): ReadRows | null => {
    switch (trigger?.kind) {
      case undefined:
        return null;
      case "pull_request":
        return picker && pullRequestRows(picker);
      case "reference":
        return referenceRows;
      case "slash":
        return slashRows;
      case "skill":
        return skillRows;
    }
  };
  const rows = readRows();
  const itemCount = rows?.items.length ?? 0;
  const menu: ComposerMenu | null =
    rows && key !== null
      ? { ...rows, key, activeIndex: Math.max(0, Math.min(activeIndex, itemCount - 1)) }
      : null;

  // Opening a catalog menu is the next consumer action. Fetch the combined
  // catalog when the cached entry is stale; a fresh entry is reused.
  const readsCatalog = trigger !== null && trigger.kind !== "pull_request";
  useEffect(() => {
    if (readsCatalog) refreshCatalogIfStale();
  }, [readsCatalog, refreshCatalogIfStale]);

  const show = (next: ComposerMenuTrigger | null): void => {
    setTrigger(next);
    setActiveIndex(0);
  };
  return {
    menu,
    sync: (draft, caret) => {
      const next = caret && !disabled ? readTrigger(catalog, draft, caret) : null;
      if (next && isSamePlace(dismissedRef.current, next)) {
        show(null);
        return;
      }
      dismissedRef.current = null;
      // The same text keeps the active row, also after a returned message moved it in the draft.
      if (next && trigger?.kind === next.kind && trigger.query === next.query) setTrigger(next);
      else show(next);
    },
    move: (direction) => {
      if (!menu || itemCount === 0) return false;
      setActiveIndex((menu.activeIndex + direction + itemCount) % itemCount);
      return true;
    },
    close: () => show(null),
    dismiss: () => {
      if (trigger?.kind === "pull_request") dismissedRef.current = trigger;
      show(null);
    },
    editFor: (index) => (rows && trigger ? rowEdit(rows, index, trigger) : null),
  };
};
