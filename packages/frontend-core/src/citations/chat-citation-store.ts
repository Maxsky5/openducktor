import { createStore, type StoreApi } from "zustand/vanilla";
import { scheduleTask, type ScheduleTask } from "../lib/scheduling";
import {
  createOwnerRecordPersistence,
  type OwnerRecordWarning,
  setOwnerWarning,
} from "../drafts/owner-record-persistence";
import {
  lockPendingItems,
  type PendingSendSnapshot,
  restorePendingItem,
  settlePendingItems,
} from "../drafts/pending-send-batch";
import type { ClientStorage } from "../platform/client-storage";
import type { ChatCitationSelector, ChatCitationSource } from "./chat-citations";
import {
  type ChatCitationOwner,
  chatCitationCodec,
  moveLegacyChatCitations,
  parseChatCitationStorageKey,
  type PersistedChatCitation,
  toChatCitationStorageKey,
} from "./chat-citation-storage";

/**
 * A passage that the next regular message of a chat carries. Only its comment can change. A
 * submitting citation is read-only until its send settles.
 */
export type ChatCitation = PersistedChatCitation & {
  revision: number;
  status: "pending" | "submitting";
  submissionId: string | null;
};

export type ChatCitationStore = {
  citationsByOwner: Record<string, ChatCitation[]>;
  persistenceWarningsByOwner: Record<string, OwnerRecordWarning>;
  /** Adds a pending citation, with the comment that the user wrote, and returns its ID. */
  addCitation: (
    ownerKey: string,
    citation: {
      source: ChatCitationSource;
      selector: ChatCitationSelector;
      markdown: string;
      comment?: string;
    },
  ) => string;
  updateComment: (ownerKey: string, id: string, comment: string) => void;
  removeCitation: (ownerKey: string, id: string) => void;
  getPendingCitations: (ownerKey: string) => ChatCitation[];
  beginSubmittingCitations: (ownerKey: string, snapshots: PendingSendSnapshot[]) => string | null;
  restoreSubmittingCitations: (submissionId: string) => void;
  completeSubmittingCitations: (submissionId: string) => void;
  getPersistenceWarning: (ownerKey: string) => OwnerRecordWarning | null;
  hydrate: (ownerKey: string) => void;
  flush: () => void;
};

/** The pending citations of one host connection. */
export type ChatCitationStoreApi = StoreApi<ChatCitationStore> & {
  /** Writes every owner with unsaved changes. It throws when it could not save an owner. */
  saveAll(): void;
  /** Cancels pending writes and the storage cleanup. Unsaved citations stay in memory. */
  dispose(): void;
};

const NO_CITATIONS: ChatCitation[] = [];

const toPersisted = ({
  id,
  source,
  selector,
  markdown,
  comment,
  createdAt,
}: ChatCitation): PersistedChatCitation => ({
  id,
  source,
  selector,
  markdown,
  comment,
  createdAt,
});

export const createChatCitationStore = ({
  storage,
  reportPersistenceError = (error) => {
    console.error(error);
  },
  scheduleTask: schedule = scheduleTask,
}: {
  storage: ClientStorage;
  reportPersistenceError?: (error: Error) => void;
  scheduleTask?: ScheduleTask;
}): ChatCitationStoreApi => {
  let nextId = 0;
  let nextRevision = 0;
  let nextSubmissionId = 0;
  const generateRevision = (): number => ++nextRevision;
  const hydratedOwners = new Set<string>();

  const readOwner = (ownerKey: string): ChatCitation[] =>
    store.getState().citationsByOwner[ownerKey] ?? NO_CITATIONS;

  const persistence = createOwnerRecordPersistence<PersistedChatCitation>({
    storage,
    codec: chatCitationCodec,
    schedule,
    readItems: (ownerKey) => readOwner(ownerKey).map(toPersisted),
    setWarning: (ownerKey, warning) => setOwnerWarning(store, ownerKey, warning),
    reportError: reportPersistenceError,
    messages: {
      tooLarge: "The cited passages are too large to save.",
      saveFailed: "Could not save cited passages.",
      cleanupFailed: "Failed to clean up saved cited passages. Check access to local storage.",
    },
  });

  const setOwner = (ownerKey: string, citations: ChatCitation[]): void => {
    store.setState((state) => ({
      citationsByOwner: { ...state.citationsByOwner, [ownerKey]: citations },
    }));
  };

  const readPending = (ownerKey: string, id: string): ChatCitation | undefined => {
    const citation = readOwner(ownerKey).find((candidate) => candidate.id === id);
    if (citation?.status === "submitting") {
      throw new Error("Cannot change a cited passage while it is being sent.");
    }
    return citation;
  };

  const settle = (submissionId: string, accepted: boolean): void => {
    const settled = settlePendingItems(
      store.getState().citationsByOwner,
      submissionId,
      (citation) => (accepted ? null : restorePendingItem(citation)),
    );
    if (!settled) return;
    store.setState({ citationsByOwner: settled.itemsByOwner });
    if (accepted)
      for (const ownerKey of settled.changedOwnerKeys) persistence.markChangedNow(ownerKey);
  };

  const store = createStore<ChatCitationStore>((_set, get) => ({
    citationsByOwner: {},
    persistenceWarningsByOwner: {},

    addCitation: (ownerKey, { source, selector, markdown, comment = "" }) => {
      if (selector.quote.trim().length === 0 || markdown.trim().length === 0) {
        throw new Error("A cited passage cannot be empty.");
      }
      const id = `citation-${Date.now()}-${++nextId}`;
      setOwner(ownerKey, [
        ...readOwner(ownerKey),
        {
          id,
          source,
          selector,
          markdown,
          comment,
          createdAt: new Date().toISOString(),
          revision: generateRevision(),
          status: "pending",
          submissionId: null,
        },
      ]);
      persistence.markChanged(ownerKey);
      return id;
    },

    updateComment: (ownerKey, id, comment) => {
      const citation = readPending(ownerKey, id);
      if (!citation || citation.comment === comment) return;
      setOwner(
        ownerKey,
        readOwner(ownerKey).map((candidate) =>
          candidate.id === id ? { ...candidate, comment, revision: generateRevision() } : candidate,
        ),
      );
      persistence.markChanged(ownerKey);
    },

    removeCitation: (ownerKey, id) => {
      if (!readPending(ownerKey, id)) return;
      setOwner(
        ownerKey,
        readOwner(ownerKey).filter((candidate) => candidate.id !== id),
      );
      persistence.markChanged(ownerKey);
    },

    getPendingCitations: (ownerKey) =>
      readOwner(ownerKey).filter((citation) => citation.status === "pending"),

    beginSubmittingCitations: (ownerKey, snapshots) => {
      const submissionId = `citations-${Date.now()}-${++nextSubmissionId}`;
      const next = lockPendingItems(readOwner(ownerKey), snapshots, submissionId);
      if (next === null) return null;
      setOwner(ownerKey, next);
      return submissionId;
    },

    restoreSubmittingCitations: (submissionId) => settle(submissionId, false),
    completeSubmittingCitations: (submissionId) => settle(submissionId, true),

    getPersistenceWarning: (ownerKey) => get().persistenceWarningsByOwner[ownerKey] ?? null,

    hydrate: (ownerKey) => {
      if (hydratedOwners.has(ownerKey)) return;
      hydratedOwners.add(ownerKey);
      const owner = parseChatCitationStorageKey(ownerKey);
      if (owner && "runnerId" in owner) {
        try {
          moveLegacyChatCitations({ storage, owner });
        } catch (error) {
          reportPersistenceError(error instanceof Error ? error : new Error(String(error)));
        }
      }
      const restored = persistence.read(ownerKey);
      if (restored && !get().citationsByOwner[ownerKey]) {
        setOwner(
          ownerKey,
          restored.items.map((citation) => ({
            ...citation,
            revision: generateRevision(),
            status: "pending",
            submissionId: null,
          })),
        );
      }
    },

    flush: persistence.flush,
  }));

  return Object.assign(store, { saveAll: persistence.saveAll, dispose: persistence.dispose });
};

/** The storage key of the owner, which also keys its citations in the store. */
export const toChatCitationOwnerKey = (owner: ChatCitationOwner | null): string | null =>
  owner === null || !owner.workspaceId.trim() ? null : toChatCitationStorageKey(owner);

/** The citations of the owner in add order, with the submitting ones. */
export const readOwnerCitations = (
  state: ChatCitationStore,
  ownerKey: string | null,
): ChatCitation[] =>
  ownerKey === null ? NO_CITATIONS : (state.citationsByOwner[ownerKey] ?? NO_CITATIONS);
