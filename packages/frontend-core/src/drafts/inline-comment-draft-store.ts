import {
  isReviewCommentInFolder,
  type ReviewComment,
  type WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ClientStorage } from "../platform/client-storage";
import type { InlineCommentOwner } from "./inline-comment-owner";
import type { DiffScope } from "../types/diff-scope";
import { scheduleTask, type ScheduleTask } from "../lib/scheduling";
import { lockPendingItems, restorePendingItem, settlePendingItems } from "./pending-send-batch";
import {
  inlineCommentDraftCodec,
  type PersistedInlineCommentDraft,
  toInlineCommentDraftStorageKey,
} from "./inline-comment-draft-storage";
import {
  createOwnerRecordPersistence,
  type OwnerRecordWarning,
  setOwnerWarning,
} from "./owner-record-persistence";

export type InlineCommentSide = ReviewComment["side"];
type InlineCommentStatus = "pending" | "submitting";
type InlineCommentPersistenceWarning = OwnerRecordWarning;

export type InlineCommentContextLine = ReviewComment["codeContext"][number];

/** A diff comment that the user can still edit, with its send state. */
export type InlineCommentDraft = ReviewComment & {
  id: string;
  revision: number;
  submissionId: string | null;
  createdAt: number;
  updatedAt: number;
  status: InlineCommentStatus;
};

export type InlineCommentDraftSnapshot = Pick<InlineCommentDraft, "id" | "revision">;

type InlineCommentLineRange = Pick<InlineCommentDraft, "startLine" | "endLine">;

export type AddInlineCommentDraftInput = Omit<ReviewComment, "language"> & {
  language?: string | null;
};

export type InlineCommentDraftStore = {
  draftsByOwner: Record<string, InlineCommentDraft[]>;
  persistenceWarningsByOwner: Record<string, InlineCommentPersistenceWarning>;
  hydratedOwners: Record<string, boolean>;
  addDraft: (ownerKey: string, draft: AddInlineCommentDraftInput) => string;
  updateDraft: (ownerKey: string, id: string, text: string) => void;
  removeDraft: (ownerKey: string, id: string) => void;
  /** Removes the comments of an owner that no longer exists, also the saved ones. */
  removeOwner: (ownerKey: string) => void;
  /** Restarts the expiry of the saved comments of an owner. */
  refreshOwner: (ownerKey: string) => void;
  /** Loads the saved comments of an owner, and returns all its comments. */
  readOwner: (ownerKey: string) => InlineCommentDraft[];
  getPendingDrafts: (ownerKey: string) => InlineCommentDraft[];
  beginSubmittingDrafts: (ownerKey: string, drafts: InlineCommentDraftSnapshot[]) => string | null;
  restoreSubmittingDrafts: (submissionId: string) => void;
  completeSubmittingDrafts: (submissionId: string) => void;
  dropDraftsForMissingFiles: (
    ownerKey: string,
    diffScope: DiffScope,
    presentFilePaths: ReadonlySet<string>,
    /** The folder of the diff. Comments of another folder stay. */
    folder?: string | null,
  ) => void;
  getDraftCount: (ownerKey: string) => number;
  getFileDraftCount: (ownerKey: string, filePath: string, diffScope?: DiffScope) => number;
  getDraftsForFile: (
    ownerKey: string,
    filePath: string,
    diffScope?: DiffScope,
  ) => InlineCommentDraft[];
  getPersistenceWarning: (ownerKey: string) => InlineCommentPersistenceWarning | null;
  hydrate: (ownerKey: string) => void;
  flush: () => void;
};

export type InlineCommentDraftStoreOptions = {
  storage: ClientStorage;
  reportPersistenceError?: (error: Error) => void;
  scheduleTask?: ScheduleTask;
};

/** The inline comment drafts of one host connection. */
export type InlineCommentDraftStoreApi = StoreApi<InlineCommentDraftStore> & {
  /**
   * Writes the drafts of every owner that has unsaved changes. It throws when it could not save an
   * owner. The drafts of that owner stay in memory.
   */
  saveAll(): void;
  /** Cancels pending writes and the storage cleanup. Unsaved drafts stay in memory. */
  dispose(): void;
};

const orderLines = (startLine: number, endLine: number): InlineCommentLineRange => {
  return startLine <= endLine ? { startLine, endLine } : { startLine: endLine, endLine: startLine };
};

const matchesRevision = (
  draft: InlineCommentDraft,
  snapshot: InlineCommentDraftSnapshot,
): boolean => draft.id === snapshot.id && draft.revision === snapshot.revision;

const compareDrafts = (left: InlineCommentDraft, right: InlineCommentDraft): number => {
  return (
    left.filePath.localeCompare(right.filePath) ||
    left.diffScope.localeCompare(right.diffScope) ||
    left.side.localeCompare(right.side) ||
    left.startLine - right.startLine ||
    left.endLine - right.endLine ||
    left.createdAt - right.createdAt ||
    left.id.localeCompare(right.id)
  );
};

const toPersistedDraft = (draft: InlineCommentDraft): PersistedInlineCommentDraft => ({
  ...(draft.workingDirectory !== undefined && { workingDirectory: draft.workingDirectory }),
  id: draft.id,
  filePath: draft.filePath,
  diffScope: draft.diffScope,
  side: draft.side,
  startLine: draft.startLine,
  endLine: draft.endLine,
  text: draft.text,
  codeContext: draft.codeContext,
  language: draft.language,
  createdAt: draft.createdAt,
});

export const createInlineCommentDraftStore = ({
  storage,
  reportPersistenceError = (error) => {
    console.error(error);
  },
  scheduleTask: schedule = scheduleTask,
}: InlineCommentDraftStoreOptions): InlineCommentDraftStoreApi => {
  const validatedOwnerScopes = new Set<string>();
  const missingDraftsBySubmission = new Map<
    string,
    Array<InlineCommentDraftSnapshot & { ownerKey: string }>
  >();
  let nextId = 0;
  let nextRevision = 0;
  let nextSubmissionId = 0;

  const generateId = (): string => `draft-${Date.now()}-${++nextId}`;
  const generateRevision = (): number => ++nextRevision;
  const generateSubmissionId = (): string => `submission-${Date.now()}-${++nextSubmissionId}`;

  const toRestoredDraft = (
    comment: PersistedInlineCommentDraft,
    updatedAt: number,
  ): InlineCommentDraft => ({
    ...comment,
    revision: generateRevision(),
    submissionId: null,
    updatedAt,
    status: "pending",
  });

  const readOwnerDrafts = (ownerKey: string): InlineCommentDraft[] =>
    store.getState().draftsByOwner[ownerKey] ?? [];

  const persistence = createOwnerRecordPersistence<PersistedInlineCommentDraft>({
    storage,
    codec: inlineCommentDraftCodec,
    schedule,
    readItems: (ownerKey) => readOwnerDrafts(ownerKey).map(toPersistedDraft),
    setWarning: (ownerKey, warning) => setOwnerWarning(store, ownerKey, warning),
    reportError: reportPersistenceError,
    messages: {
      tooLarge: "The inline comments are too large to save.",
      saveFailed: "Could not save inline comments.",
      cleanupFailed: "Failed to clean up saved Git diff comments. Check access to local storage.",
    },
  });
  const markOwnerChanged = persistence.markChanged;
  const markOwnerChangedNow = persistence.markChangedNow;

  const store = createStore<InlineCommentDraftStore>((set, get) => ({
    draftsByOwner: {},
    persistenceWarningsByOwner: {},
    hydratedOwners: {},

    addDraft: (ownerKey, draft) => {
      const text = draft.text.trim();
      if (text.length === 0) {
        throw new Error("Inline comments cannot be empty.");
      }

      const id = generateId();
      const { startLine, endLine } = orderLines(draft.startLine, draft.endLine);
      const newDraft: InlineCommentDraft = {
        id,
        filePath: draft.filePath,
        diffScope: draft.diffScope,
        startLine,
        endLine,
        side: draft.side,
        text,
        codeContext: draft.codeContext,
        language: draft.language ?? null,
        ...(draft.workingDirectory !== undefined && { workingDirectory: draft.workingDirectory }),
        revision: generateRevision(),
        submissionId: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        status: "pending",
      };
      set((state) => ({
        draftsByOwner: {
          ...state.draftsByOwner,
          [ownerKey]: [...(state.draftsByOwner[ownerKey] ?? []), newDraft],
        },
      }));
      markOwnerChanged(ownerKey);
      return id;
    },

    updateDraft: (ownerKey, id, text) => {
      const trimmedText = text.trim();
      if (trimmedText.length === 0) {
        throw new Error("Inline comments cannot be empty.");
      }
      const draft = readOwnerDrafts(ownerKey).find((candidate) => candidate.id === id);
      if (draft?.status === "submitting") {
        throw new Error("Cannot edit a git diff comment while it is being sent.");
      }

      set((state) => ({
        draftsByOwner: {
          ...state.draftsByOwner,
          [ownerKey]: (state.draftsByOwner[ownerKey] ?? []).map((currentDraft) =>
            currentDraft.id === id && currentDraft.status === "pending"
              ? {
                  ...currentDraft,
                  text: trimmedText,
                  revision: generateRevision(),
                  submissionId: null,
                  updatedAt: Date.now(),
                }
              : currentDraft,
          ),
        },
      }));
      markOwnerChanged(ownerKey);
    },

    removeDraft: (ownerKey, id) => {
      const draft = readOwnerDrafts(ownerKey).find((candidate) => candidate.id === id);
      if (draft?.status === "submitting") {
        throw new Error("Cannot remove a git diff comment while it is being sent.");
      }

      set((state) => ({
        draftsByOwner: {
          ...state.draftsByOwner,
          [ownerKey]: (state.draftsByOwner[ownerKey] ?? []).filter(
            (currentDraft) => currentDraft.id !== id,
          ),
        },
      }));
      markOwnerChanged(ownerKey);
    },

    removeOwner: (ownerKey) => {
      set((state) => ({ draftsByOwner: { ...state.draftsByOwner, [ownerKey]: [] } }));
      markOwnerChangedNow(ownerKey);
    },

    refreshOwner: (ownerKey) => {
      if (get().readOwner(ownerKey).length > 0) markOwnerChanged(ownerKey);
    },

    readOwner: (ownerKey) => {
      get().hydrate(ownerKey);
      return readOwnerDrafts(ownerKey);
    },

    getPendingDrafts: (ownerKey) =>
      readOwnerDrafts(ownerKey)
        .filter((draft) => draft.status === "pending")
        .sort(compareDrafts),

    beginSubmittingDrafts: (ownerKey, drafts) => {
      const submissionId = generateSubmissionId();
      const next = lockPendingItems(get().draftsByOwner[ownerKey] ?? [], drafts, submissionId);
      if (next === null) {
        return null;
      }
      set((state) => ({ draftsByOwner: { ...state.draftsByOwner, [ownerKey]: next } }));
      return submissionId;
    },

    restoreSubmittingDrafts: (submissionId) => {
      const missingDrafts = missingDraftsBySubmission.get(submissionId) ?? [];
      missingDraftsBySubmission.delete(submissionId);
      const state = get();
      // A draft whose file went away during the send does not come back.
      const settled = settlePendingItems<InlineCommentDraft>(
        state.draftsByOwner,
        submissionId,
        (draft, ownerKey) =>
          missingDrafts.some(
            (snapshot) => snapshot.ownerKey === ownerKey && matchesRevision(draft, snapshot),
          )
            ? null
            : restorePendingItem(draft),
      );
      if (!settled) {
        return;
      }
      set({ draftsByOwner: settled.itemsByOwner });
      for (const ownerKey of settled.changedOwnerKeys) {
        if (settled.itemsByOwner[ownerKey]?.length !== state.draftsByOwner[ownerKey]?.length) {
          markOwnerChangedNow(ownerKey);
        }
      }
    },

    completeSubmittingDrafts: (submissionId) => {
      missingDraftsBySubmission.delete(submissionId);
      const settled = settlePendingItems<InlineCommentDraft>(
        get().draftsByOwner,
        submissionId,
        () => null,
      );
      if (!settled) {
        return;
      }
      set({ draftsByOwner: settled.itemsByOwner });
      for (const ownerKey of settled.changedOwnerKeys) {
        markOwnerChangedNow(ownerKey);
      }
    },

    dropDraftsForMissingFiles: (ownerKey, diffScope, presentFilePaths, folder) => {
      const validationKey = [ownerKey, diffScope, folder ?? ""].join("\u0000");
      if (validatedOwnerScopes.has(validationKey)) {
        return;
      }
      validatedOwnerScopes.add(validationKey);

      const drafts = readOwnerDrafts(ownerKey);
      if (drafts.length === 0) {
        return;
      }

      const nextDrafts = drafts.filter((draft) => {
        if (
          draft.diffScope !== diffScope ||
          presentFilePaths.has(draft.filePath) ||
          !isReviewCommentInFolder(draft, folder)
        )
          return true;
        if (draft.status !== "submitting") return false;
        // Keep the batch locked until Send settles, then drop only these missing revisions.
        if (draft.submissionId !== null) {
          const missingDrafts = missingDraftsBySubmission.get(draft.submissionId) ?? [];
          missingDrafts.push({ ownerKey, id: draft.id, revision: draft.revision });
          missingDraftsBySubmission.set(draft.submissionId, missingDrafts);
        }
        return true;
      });
      if (nextDrafts.length === drafts.length) {
        return;
      }

      set((state) => ({
        draftsByOwner: { ...state.draftsByOwner, [ownerKey]: nextDrafts },
      }));
      markOwnerChangedNow(ownerKey);
    },

    getDraftCount: (ownerKey) => get().getPendingDrafts(ownerKey).length,

    getFileDraftCount: (ownerKey, filePath, diffScope) =>
      readOwnerDrafts(ownerKey).filter(
        (draft) =>
          draft.filePath === filePath && (diffScope == null || draft.diffScope === diffScope),
      ).length,

    getDraftsForFile: (ownerKey, filePath, diffScope) =>
      readOwnerDrafts(ownerKey)
        .filter(
          (draft) =>
            draft.filePath === filePath && (diffScope == null || draft.diffScope === diffScope),
        )
        .sort(compareDrafts),

    getPersistenceWarning: (ownerKey) => get().persistenceWarningsByOwner[ownerKey] ?? null,

    hydrate: (ownerKey) => {
      if (get().hydratedOwners[ownerKey]) return;
      const restored = persistence.read(ownerKey);
      if (restored && !get().draftsByOwner[ownerKey]) {
        set((state) => ({
          draftsByOwner: {
            ...state.draftsByOwner,
            [ownerKey]: restored.items.map((comment) =>
              toRestoredDraft(comment, restored.updatedAt),
            ),
          },
        }));
      }
      set((state) => ({ hydratedOwners: { ...state.hydratedOwners, [ownerKey]: true } }));
    },

    flush: persistence.flush,
  }));

  return Object.assign(store, {
    saveAll: persistence.saveAll,
    dispose: () => {
      persistence.dispose();
      missingDraftsBySubmission.clear();
    },
  });
};

/** The comment owner key of a session, or of the draft that starts it. */
export const sessionCommentOwnerKey = ({
  workspaceId,
  sessionId,
}: WorkspaceSessionRefInput): string =>
  toInlineCommentDraftStorageKey({ workspaceId, workspaceSessionId: sessionId });

export const toInlineCommentDraftOwnerKey = (owner: InlineCommentOwner | null): string | null => {
  if (!owner || !owner.workspaceId.trim()) return null;
  const id = owner.kind === "task" ? owner.taskId : owner.sessionId;
  if (!id.trim()) return null;
  return toInlineCommentDraftStorageKey(
    owner.kind === "task"
      ? { workspaceId: owner.workspaceId, taskId: id }
      : { workspaceId: owner.workspaceId, workspaceSessionId: id },
  );
};
