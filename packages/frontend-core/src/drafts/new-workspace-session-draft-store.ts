import { retainDraftFiles } from "./draft-files";
import {
  agentSessionModelSelectionSchema,
  runnerIdSchema,
  type AgentSessionModelSelection,
  type GitTargetBranch,
  gitTargetBranchSchema,
  sessionNameText,
  shortenPullRequestReferences,
  shortenWorkspaceSessionTitle,
  type SessionMcpServerOverrides,
  sessionMcpServerOverridesSchema,
  textAfterLeadingGoalCommand,
  type WorkspaceSessionLocation,
  workspaceSessionLocationSchema,
  type WorkspaceSessionRefInput,
  type WorkspaceSessionWorktreeInput,
  parseJsonWith,
} from "@openducktor/contracts";
import { z } from "zod";
import type { ClientStorage } from "../platform/client-storage";
import type { AgentChatDraftPersistence } from "../sessions/send/agent-chat-draft-scope";
import type { StartupAttemptStore } from "../sessions/startup/startup-attempt-store";
import { isSameModelIdentity } from "../sessions/model-selection/runner-model-availability";
import { firstMessageOutcome } from "../sessions/startup/first-message-outcome";
import { findDraftStartupAttempt, startupIsPending } from "../sessions/startup/startup-navigation";
import {
  INITIAL_WORKSPACE_SESSION_WORKTREE,
  resolveTargetBranchOnLocationChange,
} from "../workspace-sessions/create/workspace-session-worktree-rules";
import { compactSessionMcpOverrides } from "../session-mcp/session-mcp-overrides";
import {
  type AgentChatComposerDraft,
  createEmptyComposerDraft,
  normalizeComposerDraft,
} from "./agent-chat-composer-draft";
import {
  draftHasMeaningfulContent,
  draftToSerializedText,
  draftToUnsentMessageParts,
} from "./agent-chat-composer-message-parts";
import { AGENT_CHAT_DRAFT_STORAGE_TTL_MS } from "./agent-chat-draft-storage";
import type { AgentChatDraftStore } from "./agent-chat-draft-store";

const DRAFT_KEY_PREFIX = "openducktor:new-workspace-session:draft:v1:";
export const NEW_WORKSPACE_SESSION_LAST_LOCATION_STORAGE_KEY =
  "openducktor:new-workspace-session:last-location:v1";

export type WorkspaceSessionDraftLifecycle = "untouched" | "retained";

/** The kinds of session panel items that hold a draft without text. */
export const DRAFT_TOOL_ITEM_KINDS = [
  "terminal",
  "browser",
  "file",
  "comment",
  "annotation",
] as const;
export type DraftToolItemKind = (typeof DRAFT_TOOL_ITEM_KINDS)[number];

export type WorkspaceSessionDraftOptions = {
  runnerId?: string | undefined;
  location: WorkspaceSessionLocation;
  worktree: WorkspaceSessionWorktreeInput;
  existingWorktreeDirectory: string | null;
  targetBranch: GitTargetBranch | null;
  customAgentRoleId: string | null;
  selectedModel: AgentSessionModelSelection | null;
  mcpServerOverrides?: SessionMcpServerOverrides | undefined;
};

export type WorkspaceSessionDraft = {
  id: string;
  workspaceId: string;
  createdAt: number;
  updatedAt: number;
  lifecycle: WorkspaceSessionDraftLifecycle;
  composer: AgentChatComposerDraft;
  options: WorkspaceSessionDraftOptions;
};

export const DEFAULT_WORKSPACE_SESSION_DRAFT_OPTIONS: WorkspaceSessionDraftOptions = {
  location: "local_repo_root",
  worktree: INITIAL_WORKSPACE_SESSION_WORKTREE,
  existingWorktreeDirectory: null,
  targetBranch: null,
  customAgentRoleId: null,
  selectedModel: null,
};

const persistedDraftSchema = z.strictObject({
  version: z.literal(1),
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  options: z.strictObject({
    runnerId: runnerIdSchema.optional(),
    location: workspaceSessionLocationSchema,
    worktree: z.discriminatedUnion("mode", [
      z.strictObject({
        mode: z.literal("from_branch"),
        name: z.string(),
        branchName: z.string(),
      }),
      z.strictObject({
        mode: z.literal("from_name"),
        name: z.string(),
        branchName: z.string().nullable(),
      }),
    ]),
    existingWorktreeDirectory: z.string().min(1).nullable(),
    targetBranch: gitTargetBranchSchema.nullable(),
    customAgentRoleId: z.string().min(1).nullable(),
    selectedModel: agentSessionModelSelectionSchema.nullable(),
    mcpServerOverrides: sessionMcpServerOverridesSchema.optional(),
  }),
});

export const toNewWorkspaceSessionDraftStorageKey = (
  workspaceId: string,
  draftId: string,
): string => `${DRAFT_KEY_PREFIX}${encodeURIComponent(workspaceId)}:${encodeURIComponent(draftId)}`;

const chatIdentityFor = (workspaceId: string, draftId: string) => ({
  workspaceId,
  newSessionDraftId: draftId,
});

/** The runner does not count, because the workspace remembers the last choice of the user. */
const isDraftUntouched = (
  composer: AgentChatComposerDraft,
  options: WorkspaceSessionDraftOptions,
  defaultLocation: WorkspaceSessionLocation = "local_repo_root",
): boolean =>
  !draftHasMeaningfulContent(composer) &&
  options.location === defaultLocation &&
  options.worktree.mode === "from_name" &&
  options.worktree.name === "" &&
  options.worktree.branchName === null &&
  options.existingWorktreeDirectory === null &&
  options.targetBranch === null &&
  options.customAgentRoleId === null &&
  options.selectedModel === null &&
  compactSessionMcpOverrides(options.mcpServerOverrides) === undefined;

/**
 * The title of a draft: its first line with text, or "New session". A submitted message already
 * gives the title that the host gives to its session, so the title stays when the session opens.
 */
export const workspaceSessionDraftTitle = (
  draft: Pick<WorkspaceSessionDraft, "composer">,
  submittedComposer?: AgentChatComposerDraft | null,
): string => {
  if (submittedComposer) {
    const text = sessionNameText(draftToUnsentMessageParts(submittedComposer));
    return shortenWorkspaceSessionTitle(text) ?? "New session";
  }
  // A pull request shows as its chip text, as the host names the session.
  const serialized = shortenPullRequestReferences(draftToSerializedText(draft.composer));
  // A `/goal` message names the session by its objective, as the host does.
  const text = textAfterLeadingGoalCommand(serialized)?.trim() || serialized;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return "New session";
};

const stripWorkspaceScopedReferences = (
  composer: AgentChatComposerDraft,
  keepWorkspaceLinks = false,
) => {
  let removedReferenceCount = 0;
  const segments = composer.segments.filter((segment) => {
    if (
      segment.kind === "file_reference" ||
      segment.kind === "skill_mention" ||
      segment.kind === "subagent_reference" ||
      (!keepWorkspaceLinks &&
        (segment.kind === "session_mention" || segment.kind === "pull_request_reference"))
    ) {
      removedReferenceCount += 1;
      return false;
    }
    return true;
  });
  return {
    composer: normalizeComposerDraft({ ...composer, segments }),
    removedReferenceCount,
  };
};

type DraftRecord = {
  draft: WorkspaceSessionDraft;
  initialLocation: WorkspaceSessionLocation;
  persistedStorageKey: string | null;
  /** True when a runner switch kept `selectedModel` and it has not yet been validated on the new runner. */
  modelValidationPending: boolean;
  /**
   * The items of each kind. Null: the page of a loaded draft has not reported the kind yet. The
   * draft stays until then, because it can have terminals or web pages.
   */
  toolItems: Map<DraftToolItemKind, ReadonlySet<string> | null>;
};

const newDraftRecord = (
  draft: WorkspaceSessionDraft,
  initialLocation: WorkspaceSessionLocation,
  loaded?: { storageKey: string; unreportedKinds: readonly DraftToolItemKind[] },
): DraftRecord => ({
  draft,
  initialLocation,
  persistedStorageKey: loaded?.storageKey ?? null,
  modelValidationPending: false,
  toolItems: new Map(loaded?.unreportedKinds.map((kind) => [kind, null])),
});

const NO_ITEMS: ReadonlySet<string> = new Set();

const hasToolItems = ({ toolItems }: DraftRecord): boolean =>
  [...toolItems.values()].some((ids) => ids === null || ids.size > 0);

const hasHostTools = ({ toolItems }: DraftRecord): boolean =>
  (["terminal", "browser"] as const).some((kind) => (toolItems.get(kind)?.size ?? 0) > 0);

/** A draft with the runner of its terminals and web pages. An old draft has no runner. */
export type SessionDraftRef = WorkspaceSessionRefInput & { runnerId?: string | undefined };

export type NewWorkspaceSessionDraftStoreOptions = {
  storage: ClientStorage;
  chatDrafts: AgentChatDraftStore;
  startupAttempts?: StartupAttemptStore;
  /** A client with session panels in its drafts. Without it, saved drafts load and expire alone. */
  tools?: {
    /**
     * Closes the terminals and the web pages of an expired draft. A rejection lists the draft
     * again, so the user can discard it. Returns false when the draft has a session, which keeps
     * its panels and comments.
     */
    releaseExpired(draft: SessionDraftRef): Promise<boolean>;
    /** Removes the saved panels and comments of a draft that ended without a session. */
    forget(owner: WorkspaceSessionRefInput): void;
    /** Restarts the expiry of the saved diff comments of a draft. */
    refreshComments(owner: WorkspaceSessionRefInput): void;
  };
  now?: () => Date;
};

export type NewWorkspaceSessionDraftStore = {
  subscribe(listener: () => void): () => void;
  getSnapshot(): readonly WorkspaceSessionDraft[];
  getDraft(draftId: string): WorkspaceSessionDraft | null;
  isStarting(draftId: string): boolean;
  createDraft(workspaceId: string): WorkspaceSessionDraft;
  ensureDraftForNewSession(
    workspaceId: string,
    activeDraftId: string | null,
  ): WorkspaceSessionDraft;
  updateComposer(draftId: string, composer: AgentChatComposerDraft): number;
  updateOptions(
    draftId: string,
    patch: Partial<WorkspaceSessionDraftOptions>,
  ): WorkspaceSessionDraft | null;
  switchRunner(draftId: string, runnerId: string): { removedReferenceCount: number };
  isModelValidationPending(draftId: string): boolean;
  confirmModelValidation(draftId: string): void;
  switchWorkspace(draftId: string, nextWorkspaceId: string): { removedReferenceCount: number };
  composerPersistence(draftId: string): AgentChatDraftPersistence;
  attachDraftView(draftId: string): () => void;
  discard(draftId: string): boolean;
  /** True when the user changed the text or an option of the draft. Its tool items do not count. */
  isEdited(draftId: string): boolean;
  /**
   * Sets the current panel items of one kind. Call it only while the list of that kind is current.
   * A new item restarts the expiry of the draft. A draft that loses its last item and has no edit
   * is untouched again.
   */
  setToolItems(draftId: string, kind: DraftToolItemKind, itemIds: ReadonlySet<string>): void;
  /** True for a draft in memory or in a saved record, which another page of this client can own. */
  hasDraft(workspaceId: string, draftId: string): boolean;
  /** The drafts of this run with a terminal or a web page, also a draft that starts. */
  draftsWithHostTools(): SessionDraftRef[];
  /** True for a draft with panel items, and for a loaded draft before its page lists them. */
  hasToolItems(draftId: string): boolean;
  /**
   * Unlists a draft whose session exists. Its panel items stay with the session. The returned
   * function removes the saved text. Until then, a reload finds the draft again.
   */
  retireStarted(draft: WorkspaceSessionRefInput): () => void;
  pruneRemovedWorkspaces(knownWorkspaceIds: ReadonlySet<string>): void;
  dispose(): void;
};

export const createNewWorkspaceSessionDraftStore = ({
  storage,
  chatDrafts,
  startupAttempts,
  tools,
  now = () => new Date(),
}: NewWorkspaceSessionDraftStoreOptions): NewWorkspaceSessionDraftStore => {
  const records = new Map<string, DraftRecord>();
  const listeners = new Set<() => void>();
  const activeViewCounts = new Map<string, number>();
  const composerExternalListeners = new Map<string, Set<() => void>>();
  let snapshot: readonly WorkspaceSessionDraft[] = [];
  let hydrated = false;

  const removeKey = (key: string): void => {
    try {
      storage.removeItem(key);
    } catch (cause) {
      console.error(
        new Error(`Failed to remove new session draft storage key "${key}".`, { cause }),
      );
    }
  };

  const publish = (): void => {
    snapshot = [...records.values()].map((entry) => entry.draft);
    for (const listener of listeners) listener();
  };

  const isStarting = (draftId: string): boolean => {
    if (!startupAttempts) return false;
    const attempt = findDraftStartupAttempt(startupAttempts.getSnapshot(), draftId);
    return attempt !== null && startupIsPending(attempt);
  };

  const recordIsEdited = ({ draft, initialLocation }: DraftRecord): boolean =>
    !isDraftUntouched(draft.composer, draft.options, initialLocation);

  const updateLifecycle = (record: DraftRecord): void => {
    const lifecycle = recordIsEdited(record) || hasToolItems(record) ? "retained" : "untouched";
    if (record.draft.lifecycle !== lifecycle) record.draft = { ...record.draft, lifecycle };
  };

  /** Applies a change to a draft, and derives its lifecycle again. */
  const changeDraft = (record: DraftRecord, change: Partial<WorkspaceSessionDraft>): void => {
    record.draft = { ...record.draft, ...change };
    updateLifecycle(record);
  };

  const persistMetadata = (record: DraftRecord): void => {
    const { draft } = record;
    if (draft.lifecycle === "untouched") {
      if (record.persistedStorageKey) {
        removeKey(record.persistedStorageKey);
        record.persistedStorageKey = null;
      }
      return;
    }
    const key = toNewWorkspaceSessionDraftStorageKey(draft.workspaceId, draft.id);
    const compactedMcp = compactSessionMcpOverrides(draft.options.mcpServerOverrides);
    const { mcpServerOverrides: _droppedMcp, ...baseOptions } = draft.options;
    const payload: z.input<typeof persistedDraftSchema> = {
      version: 1,
      id: draft.id,
      workspaceId: draft.workspaceId,
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      options: compactedMcp ? { ...baseOptions, mcpServerOverrides: compactedMcp } : baseOptions,
    };
    try {
      storage.setItem(key, JSON.stringify(payload));
      if (record.persistedStorageKey && record.persistedStorageKey !== key) {
        removeKey(record.persistedStorageKey);
      }
      record.persistedStorageKey = key;
    } catch (cause) {
      console.error(new Error(`Failed to persist new session draft "${key}".`, { cause }));
    }
  };

  const readLastLocation = (): WorkspaceSessionLocation => {
    try {
      const parsed = workspaceSessionLocationSchema.safeParse(
        storage.getItem(NEW_WORKSPACE_SESSION_LAST_LOCATION_STORAGE_KEY),
      );
      return parsed.success ? parsed.data : "local_repo_root";
    } catch (cause) {
      console.error(new Error("Failed to read last workspace session work location.", { cause }));
      return "local_repo_root";
    }
  };

  const ensureHydrated = (): void => {
    if (hydrated) return;
    hydrated = true;
    const keys: string[] = [];
    try {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(DRAFT_KEY_PREFIX)) keys.push(key);
      }
    } catch (cause) {
      console.error(new Error("Failed to read stored new session drafts.", { cause }));
      return;
    }
    const nowMs = now().getTime();
    const initialLocation = tools ? readLastLocation() : "local_repo_root";
    for (const key of keys) {
      let raw: string | null = null;
      try {
        raw = storage.getItem(key);
      } catch (cause) {
        console.error(
          new Error(`Failed to read new session draft storage key "${key}".`, { cause }),
        );
        continue;
      }
      if (!raw) continue;
      const data = parseJsonWith(persistedDraftSchema, raw);
      if (!data || toNewWorkspaceSessionDraftStorageKey(data.workspaceId, data.id) !== key) {
        removeKey(key);
        continue;
      }
      const load = (): void => {
        if (records.has(data.id)) return;
        const composer = chatDrafts.hydrate(chatIdentityFor(data.workspaceId, data.id), null);
        if (!tools && isDraftUntouched(composer, data.options)) {
          removeKey(key);
          return;
        }
        const draft: WorkspaceSessionDraft = {
          id: data.id,
          workspaceId: data.workspaceId,
          createdAt: data.createdAt,
          updatedAt: data.updatedAt,
          lifecycle: "retained",
          composer,
          options: data.options,
        };
        records.set(
          data.id,
          newDraftRecord(draft, initialLocation, {
            storageKey: key,
            unreportedKinds: tools ? DRAFT_TOOL_ITEM_KINDS : [],
          }),
        );
      };
      const ageMs = nowMs - data.updatedAt;
      if (ageMs >= 0 && ageMs < AGENT_CHAT_DRAFT_STORAGE_TTL_MS) load();
      else if (tools) {
        // The key stays until the host closed the tools, so a failed or cut release runs again.
        const owner = { workspaceId: data.workspaceId, sessionId: data.id };
        void tools.releaseExpired({ ...owner, runnerId: data.options.runnerId }).then(
          (isReleased) => {
            chatDrafts.clear(chatIdentityFor(data.workspaceId, data.id));
            removeKey(key);
            if (isReleased) tools.forget(owner);
          },
          () => {
            load();
            publish();
          },
        );
      } else removeKey(key);
    }
    if (records.size > 0) {
      snapshot = [...records.values()].map((entry) => entry.draft);
    }
  };

  const unlistRecord = (draftId: string): void => {
    records.delete(draftId);
    activeViewCounts.delete(draftId);
    composerExternalListeners.delete(draftId);
  };

  const removeSavedDraft = (record: DraftRecord): void => {
    chatDrafts.clear(chatIdentityFor(record.draft.workspaceId, record.draft.id));
    if (record.persistedStorageKey) {
      removeKey(record.persistedStorageKey);
    }
  };

  /** Removes a draft that ends without a session, with its saved panels and comments. */
  const endRecord = (record: DraftRecord): void => {
    const { id, workspaceId } = record.draft;
    unlistRecord(id);
    removeSavedDraft(record);
    tools?.forget({ workspaceId, sessionId: id });
  };

  /**
   * The drafts whose session is saved, by startup attempt, while the first message can still fail.
   * Their saved text stays, so a reload finds it and gives it to the session.
   */
  const unsentDrafts = new Map<string, DraftRecord>();

  const retireSavedDrafts = (): void => {
    if (!startupAttempts || (records.size === 0 && unsentDrafts.size === 0)) return;
    let changed = false;
    for (const attempt of startupAttempts.getSnapshot()) {
      const { ownership, origin } = attempt;
      if (ownership.state !== "saved" || origin.scope.kind !== "workspace") continue;
      const { draftId } = origin.scope;
      const record = draftId && records.get(draftId);
      if (!record) continue;
      unlistRecord(draftId);
      changed = true;
      // Only a session with the ID of the draft finds the saved draft again.
      const isReserved =
        ownership.target.kind === "workspace" && ownership.target.record.id === draftId;
      if (isReserved) unsentDrafts.set(attempt.id, record);
      else removeSavedDraft(record);
    }
    for (const [attemptId, record] of unsentDrafts) {
      const attempt = startupAttempts.getAttempt(attemptId);
      if (attempt && firstMessageOutcome(attempt) === null) continue;
      unsentDrafts.delete(attemptId);
      // A lost attempt has no known outcome, so the next load of the drafts decides.
      if (attempt) removeSavedDraft(record);
    }
    if (changed) publish();
  };

  const unsubscribeStartupAttempts = startupAttempts?.subscribe(retireSavedDrafts) ?? null;

  const createDraft = (workspaceId: string): WorkspaceSessionDraft => {
    ensureHydrated();
    const timestamp = now().getTime();
    const initialLocation = readLastLocation();
    const draft: WorkspaceSessionDraft = {
      id: crypto.randomUUID(),
      workspaceId,
      createdAt: timestamp,
      updatedAt: timestamp,
      lifecycle: "untouched",
      composer: createEmptyComposerDraft(),
      options: { ...DEFAULT_WORKSPACE_SESSION_DRAFT_OPTIONS, location: initialLocation },
    };
    records.set(draft.id, newDraftRecord(draft, initialLocation));
    publish();
    return draft;
  };

  const updateComposer = (draftId: string, composer: AgentChatComposerDraft): number => {
    ensureHydrated();
    const record = records.get(draftId);
    if (!record || isStarting(draftId)) return 0;
    const identity = chatIdentityFor(record.draft.workspaceId, draftId);
    const version = chatDrafts.set(identity, null, composer);
    const storedComposer = chatDrafts.hydrate(identity, null);
    changeDraft(record, { composer: storedComposer, updatedAt: now().getTime() });
    persistMetadata(record);
    publish();
    return version;
  };

  /** Tells the mounted composer that its draft changed outside the editor. */
  const notifyComposer = (draftId: string): void => {
    for (const listener of composerExternalListeners.get(draftId) ?? []) listener();
  };

  const flush = (draftId: string): Promise<void> => {
    ensureHydrated();
    const record = records.get(draftId);
    if (!record) return Promise.resolve();
    persistMetadata(record);
    return chatDrafts.flush(chatIdentityFor(record.draft.workspaceId, draftId));
  };

  /** Restarts the expiry of the draft and of its saved text and comments. */
  const restartExpiry = (record: DraftRecord): void => {
    const { id, workspaceId, composer } = record.draft;
    changeDraft(record, { updatedAt: now().getTime() });
    if (draftHasMeaningfulContent(composer)) {
      chatDrafts.set(chatIdentityFor(workspaceId, id), null, composer);
    }
    tools?.refreshComments({ workspaceId, sessionId: id });
  };

  const setToolItems = (
    draftId: string,
    kind: DraftToolItemKind,
    itemIds: ReadonlySet<string>,
  ): void => {
    ensureHydrated();
    const record = records.get(draftId);
    if (!record) return;
    const isFirstReport = record.toolItems.get(kind) === null;
    const previous = record.toolItems.get(kind) ?? NO_ITEMS;
    const hasNewItem = [...itemIds].some((id) => !previous.has(id));
    if (!isFirstReport && !hasNewItem && previous.size === itemIds.size) return;
    record.toolItems.set(kind, new Set(itemIds));
    const before = record.draft;
    // The first report after a load finds the items of the last run, which are not new. A start holds
    // the text version, and a failed start gives the text back only while that version stays.
    if (hasNewItem && !isFirstReport && !isStarting(draftId)) restartExpiry(record);
    else updateLifecycle(record);
    if (record.draft === before) return;
    persistMetadata(record);
    publish();
    if (record.draft.lifecycle === "retained") return;
    // The view can attach later in the same commit, so the check waits as a view release does.
    queueMicrotask(() => {
      if ((activeViewCounts.get(draftId) ?? 0) === 0) leaveDraft(draftId);
    });
  };

  const leaveDraft = (draftId: string): void => {
    ensureHydrated();
    const record = records.get(draftId);
    if (!record) return;
    if (record.draft.lifecycle === "untouched" && !isStarting(draftId)) {
      endRecord(record);
      publish();
    } else {
      void flush(draftId);
    }
  };

  return {
    subscribe(listener) {
      ensureHydrated();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      ensureHydrated();
      return snapshot;
    },
    getDraft(draftId) {
      ensureHydrated();
      return records.get(draftId)?.draft ?? null;
    },
    isStarting,
    createDraft,
    ensureDraftForNewSession(workspaceId, activeDraftId) {
      ensureHydrated();
      if (activeDraftId) {
        const active = records.get(activeDraftId)?.draft;
        if (
          active &&
          active.workspaceId === workspaceId &&
          active.lifecycle === "untouched" &&
          !isStarting(active.id)
        ) {
          return active;
        }
      }
      return createDraft(workspaceId);
    },
    updateComposer,
    updateOptions(draftId, patch) {
      ensureHydrated();
      const record = records.get(draftId);
      if (!record || isStarting(draftId)) return null;
      const rawNext: WorkspaceSessionDraftOptions = { ...record.draft.options, ...patch };
      const previousRuntimeKind = record.draft.options.selectedModel?.runtimeKind ?? null;
      const nextRuntimeKind = rawNext.selectedModel?.runtimeKind ?? null;
      const runtimeChanged =
        patch.selectedModel !== undefined &&
        previousRuntimeKind !== null &&
        nextRuntimeKind !== previousRuntimeKind;
      const folderChanged =
        rawNext.location !== record.draft.options.location ||
        rawNext.existingWorktreeDirectory !== record.draft.options.existingWorktreeDirectory;
      const nextMcpOverrides =
        (runtimeChanged || folderChanged) && patch.mcpServerOverrides === undefined
          ? undefined
          : compactSessionMcpOverrides(rawNext.mcpServerOverrides);
      const nextOptions: WorkspaceSessionDraftOptions = {
        ...rawNext,
        targetBranch:
          rawNext.location !== record.draft.options.location
            ? resolveTargetBranchOnLocationChange(rawNext.location, rawNext.targetBranch)
            : rawNext.targetBranch,
        mcpServerOverrides: nextMcpOverrides,
      };
      if (patch.location !== undefined) {
        try {
          storage.setItem(NEW_WORKSPACE_SESSION_LAST_LOCATION_STORAGE_KEY, nextOptions.location);
        } catch (cause) {
          console.error(
            new Error("Failed to save last workspace session work location.", { cause }),
          );
        }
      }
      if (
        patch.selectedModel !== undefined &&
        !isSameModelIdentity(record.draft.options.selectedModel, patch.selectedModel)
      ) {
        record.modelValidationPending = false;
      }
      changeDraft(record, { options: nextOptions, updatedAt: now().getTime() });
      persistMetadata(record);
      publish();
      return record.draft;
    },
    switchRunner(draftId, runnerId) {
      ensureHydrated();
      const record = records.get(draftId);
      if (!record || isStarting(draftId) || record.draft.options.runnerId === runnerId)
        return { removedReferenceCount: 0 };
      const { composer, removedReferenceCount } = stripWorkspaceScopedReferences(
        record.draft.composer,
        true,
      );
      const { location, customAgentRoleId, selectedModel } = record.draft.options;
      // The panel items belong to the first runner, so they do not move.
      record.toolItems.clear();
      record.modelValidationPending = selectedModel !== null;
      record.draft = {
        ...record.draft,
        options: {
          ...DEFAULT_WORKSPACE_SESSION_DRAFT_OPTIONS,
          location,
          customAgentRoleId,
          selectedModel,
          runnerId,
        },
      };
      updateComposer(draftId, composer);
      if (removedReferenceCount) notifyComposer(draftId);
      return { removedReferenceCount };
    },
    isModelValidationPending(draftId) {
      ensureHydrated();
      return records.get(draftId)?.modelValidationPending ?? false;
    },
    confirmModelValidation(draftId) {
      ensureHydrated();
      const record = records.get(draftId);
      if (!record?.modelValidationPending) return;
      record.modelValidationPending = false;
      publish();
    },
    switchWorkspace(draftId, nextWorkspaceId) {
      ensureHydrated();
      const record = records.get(draftId);
      if (!record || isStarting(draftId) || record.draft.workspaceId === nextWorkspaceId) {
        return { removedReferenceCount: 0 };
      }
      const { composer: nextComposer, removedReferenceCount } = stripWorkspaceScopedReferences(
        record.draft.composer,
      );
      const nextOptions: WorkspaceSessionDraftOptions = {
        ...DEFAULT_WORKSPACE_SESSION_DRAFT_OPTIONS,
        location: record.draft.options.location,
        customAgentRoleId: record.draft.options.customAgentRoleId,
      };
      retainDraftFiles(nextComposer, console.error);
      chatDrafts.clear(chatIdentityFor(record.draft.workspaceId, draftId));
      if (draftHasMeaningfulContent(nextComposer)) {
        chatDrafts.set(chatIdentityFor(nextWorkspaceId, draftId), null, nextComposer);
      }
      // The panel items belong to the first workspace, so they do not move.
      record.toolItems.clear();
      record.modelValidationPending = false;
      changeDraft(record, {
        workspaceId: nextWorkspaceId,
        composer: nextComposer,
        options: nextOptions,
        updatedAt: now().getTime(),
      });
      persistMetadata(record);
      publish();
      if (removedReferenceCount > 0) notifyComposer(draftId);
      return { removedReferenceCount };
    },
    /**
     * Bridges a draft to `useAgentChatComposerDraftState`.
     * `clear()` is a no-op during submission so the draft stays intact until host save confirmation.
     */
    composerPersistence(draftId): AgentChatDraftPersistence {
      return {
        targetKey: `new-workspace-session:${draftId}`,
        hydrate: () => {
          ensureHydrated();
          return records.get(draftId)?.draft.composer ?? createEmptyComposerDraft();
        },
        set: (draft) => updateComposer(draftId, draft),
        readVersion: () => {
          ensureHydrated();
          const record = records.get(draftId);
          return record
            ? chatDrafts.readVersion(chatIdentityFor(record.draft.workspaceId, draftId))
            : null;
        },
        clear: () => false,
        updateExternal: (updater) => {
          const composer = records.get(draftId)?.draft.composer;
          if (!composer || isStarting(draftId)) return false;
          const next = updater(composer);
          if (!next || next === composer) return false;
          updateComposer(draftId, next);
          notifyComposer(draftId);
          return true;
        },
        subscribeExternalChange: (listener) => {
          let draftListeners = composerExternalListeners.get(draftId);
          if (!draftListeners) {
            draftListeners = new Set();
            composerExternalListeners.set(draftId, draftListeners);
          }
          draftListeners.add(listener);
          return () => {
            draftListeners?.delete(listener);
            if (draftListeners?.size === 0) composerExternalListeners.delete(draftId);
          };
        },
        flush: () => flush(draftId),
      };
    },
    /**
     * Acquires a view lease for `draftId`. When the last view releases after a microtask grace
     * window (tolerating StrictMode remounts), untouched drafts discard and retained drafts flush.
     * Intentional discards, save retirements, and workspace switches suppress leave automatically.
     */
    attachDraftView(draftId) {
      ensureHydrated();
      const attachedWorkspaceId = records.get(draftId)?.draft.workspaceId ?? null;
      activeViewCounts.set(draftId, (activeViewCounts.get(draftId) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const nextCount = (activeViewCounts.get(draftId) ?? 0) - 1;
        if (nextCount <= 0) activeViewCounts.delete(draftId);
        else activeViewCounts.set(draftId, nextCount);
        queueMicrotask(() => {
          if ((activeViewCounts.get(draftId) ?? 0) > 0) return;
          const record = records.get(draftId);
          if (!record) return;
          if (attachedWorkspaceId !== null && record.draft.workspaceId !== attachedWorkspaceId) {
            return;
          }
          leaveDraft(draftId);
        });
      };
    },
    discard(draftId) {
      ensureHydrated();
      const record = records.get(draftId);
      if (!record || isStarting(draftId)) return false;
      endRecord(record);
      publish();
      if (startupAttempts) {
        for (const attempt of startupAttempts.getSnapshot()) {
          if (
            attempt.ownership.state !== "saved" &&
            attempt.origin.scope.kind === "workspace" &&
            attempt.origin.scope.draftId === draftId
          ) {
            startupAttempts.release(attempt.id);
          }
        }
      }
      return true;
    },
    isEdited(draftId) {
      ensureHydrated();
      const record = records.get(draftId);
      return record !== undefined && recordIsEdited(record);
    },
    setToolItems,
    hasDraft(workspaceId, draftId) {
      ensureHydrated();
      if (records.get(draftId)?.draft.workspaceId === workspaceId) return true;
      try {
        const key = toNewWorkspaceSessionDraftStorageKey(workspaceId, draftId);
        return storage.getItem(key) !== null;
      } catch (cause) {
        console.error(new Error("Failed to read stored new session drafts.", { cause }));
        // The draft can exist, so its saved panels stay.
        return true;
      }
    },
    draftsWithHostTools() {
      ensureHydrated();
      return [...records.values()].flatMap((record) =>
        hasHostTools(record)
          ? [
              {
                workspaceId: record.draft.workspaceId,
                sessionId: record.draft.id,
                runnerId: record.draft.options.runnerId,
              },
            ]
          : [],
      );
    },
    hasToolItems(draftId) {
      ensureHydrated();
      const record = records.get(draftId);
      return record !== undefined && hasToolItems(record);
    },
    retireStarted({ workspaceId, sessionId }) {
      ensureHydrated();
      const record = records.get(sessionId);
      if (record?.draft.workspaceId !== workspaceId) return () => {};
      unlistRecord(sessionId);
      publish();
      return () => removeSavedDraft(record);
    },
    pruneRemovedWorkspaces(knownWorkspaceIds) {
      ensureHydrated();
      let changed = false;
      for (const [draftId, record] of records.entries()) {
        if (knownWorkspaceIds.has(record.draft.workspaceId)) continue;
        if (isStarting(draftId)) continue;
        endRecord(record);
        changed = true;
      }
      if (changed) publish();
    },
    dispose() {
      unsubscribeStartupAttempts?.();
      unsentDrafts.clear();
      activeViewCounts.clear();
      composerExternalListeners.clear();
      listeners.clear();
    },
  };
};
