import type { ClientStorage } from "../platform/client-storage";
import { memoryDeviceFiles, type DeviceFileReference } from "../platform/device-file";
import { createDraftFiles, retainDraftFiles, type DraftDeviceFiles } from "./draft-files";
import { scheduleTask, type ScheduleTask } from "../lib/scheduling";
import {
  type AgentChatComposerAttachment,
  type AgentChatComposerDraft,
  createEmptyComposerDraft,
} from "./agent-chat-composer-draft";
import {
  AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES,
  type AgentChatDraftSessionIdentity,
  type AgentChatDraftIdentity,
  cleanupExpiredAgentChatDraftStorage as cleanupExpiredDraftStorage,
  moveLegacyAgentChatDraft,
  readAgentChatDraftFromStorage,
  removeAgentChatDraftFromStorage,
  toAgentChatDraftStorageKey,
  writeAgentChatDraftToStorage,
} from "./agent-chat-draft-storage";

export type AgentChatDraftCleanupTarget = AgentChatDraftSessionIdentity & {
  taskId: string;
};

/** A draft over the storage limit. The composer keeps it, but the device does not save it. */
export class ChatDraftTooLargeError extends Error {
  constructor(readonly byteLength: number) {
    super(
      `This message draft is too long to keep on this device (${byteLength} bytes, maximum ${AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES} bytes). Shorten it or send it before you close the app.`,
    );
    this.name = "ChatDraftTooLargeError";
  }
}

export type AgentChatDraftStoreOptions = {
  storage: ClientStorage;
  deviceFiles?: DraftDeviceFiles;
  /** Only the original embedded runner owns v2 drafts. Undefined means discovery is pending. */
  isLegacyRunner?: (runnerId: string) => boolean | undefined;
  reportPersistenceError?: (error: Error) => void;
  now?: () => Date;
  scheduleTask?: ScheduleTask;
};

/** The chat composer drafts of one host connection. */
export type AgentChatDraftStore = {
  /**
   * Returns the draft in memory, or reads it from storage. A read from storage first moves the
   * draft of the session from its old key. The first read also removes expired drafts.
   */
  hydrate(identity: AgentChatDraftIdentity, taskId: string | null): AgentChatComposerDraft;
  /** Keeps the draft in memory and schedules a write. Returns the user version for `clear`. */
  set(
    identity: AgentChatDraftIdentity,
    taskId: string | null,
    draft: AgentChatComposerDraft,
  ): number;
  /**
   * Reads the latest draft, applies an update, and saves it when the updater returns a new draft
   * object. Returns `false` when the updater returns `null` or the unchanged draft reference.
   */
  update(
    identity: AgentChatDraftIdentity,
    taskId: string | null,
    updater: (current: AgentChatComposerDraft) => AgentChatComposerDraft | null,
  ): boolean;
  readVersion(identity: AgentChatDraftIdentity): number | null;
  subscribeChanged(identity: AgentChatDraftIdentity, onChange: () => void): () => void;
  subscribeCleared(identity: AgentChatDraftIdentity, onClear: () => void): () => void;
  /**
   * Removes the draft from memory and storage. With `onlyIfVersion`, it keeps a draft that the
   * user changed after that version and returns `false`. With `throwOnStorageError`, a storage
   * failure throws and the draft stays in memory. Otherwise it reports the failure.
   */
  clear(
    identity: AgentChatDraftIdentity,
    options?: { onlyIfVersion?: number | null; throwOnStorageError?: boolean },
  ): boolean;
  /** Saves the device files and writes the draft now. It reports a failure and does not reject. */
  flush(identity: AgentChatDraftIdentity): Promise<void>;
  /** Removes the drafts of each target. It throws one error after it tried every target. */
  clearForTargets(targets: AgentChatDraftCleanupTarget[]): void;
  cleanupExpired(): void;
  /**
   * Writes every unsaved draft now. Each write starts before the first await. Thus a page that
   * unloads next keeps each draft that has no attachment to save. It rejects when it could not
   * save a draft. That draft stays in memory.
   */
  saveAll(): Promise<void>;
  /** Cancel timers and let active device writes finish before the host store can be removed. */
  dispose(): Promise<void>;
};

type DraftMemoryEntry = {
  identity: AgentChatDraftIdentity;
  taskId: string | null;
  draft: AgentChatComposerDraft;
  version: number;
  userVersion: number;
  persistedVersion: number;
  cancelMaxFlush: (() => void) | null;
  cancelTrailingFlush: (() => void) | null;
  isFlushing: boolean;
  flushPromise: Promise<void> | null;
  savedFiles: Map<DeviceFileReference | NonNullable<AgentChatComposerAttachment["source"]>, string>;
  /** Why the last flush failed. A successful flush sets it to `null`. */
  saveError: Error | null;
};

const MAX_WAIT_MS = 2_000;
const TRAILING_WAIT_MS = 1_000;

const createEntry = (
  identity: AgentChatDraftIdentity,
  taskId: string | null,
  draft: AgentChatComposerDraft,
): DraftMemoryEntry => ({
  identity,
  taskId,
  draft,
  version: 0,
  userVersion: 0,
  persistedVersion: 0,
  cancelMaxFlush: null,
  cancelTrailingFlush: null,
  isFlushing: false,
  flushPromise: null,
  savedFiles: new Map(),
  saveError: null,
});

const clearEntryTimers = (entry: DraftMemoryEntry): void => {
  entry.cancelMaxFlush?.();
  entry.cancelMaxFlush = null;
  entry.cancelTrailingFlush?.();
  entry.cancelTrailingFlush = null;
};

export const createAgentChatDraftStore = ({
  storage: base,
  isLegacyRunner = () => false,
  deviceFiles = { store: memoryDeviceFiles(), serverId: async () => "memory" },
  reportPersistenceError: persistenceErrorReporter = (error) => {
    console.error(error);
  },
  now = () => new Date(),
  scheduleTask: scheduleDraftTask = scheduleTask,
}: AgentChatDraftStoreOptions): AgentChatDraftStore => {
  const draftEntries = new Map<string, DraftMemoryEntry>();
  const pendingDraft = createEmptyComposerDraft();
  const changeListeners = new Map<string, Set<() => void>>();
  const clearListeners = new Map<string, Set<() => void>>();
  let userVersion = 0;
  let didRunExpiredCleanup = false;

  const reportPersistenceError = (cause: unknown): void => {
    persistenceErrorReporter(cause instanceof Error ? cause : new Error(String(cause)));
  };

  const files = createDraftFiles(base, deviceFiles, reportPersistenceError);
  const { storage } = files;

  const readEntry = (identity: AgentChatDraftIdentity): DraftMemoryEntry | null =>
    draftEntries.get(toAgentChatDraftStorageKey(identity)) ?? null;

  const upsertEntry = (
    identity: AgentChatDraftIdentity,
    taskId: string | null,
    draft: AgentChatComposerDraft,
  ): DraftMemoryEntry => {
    const key = toAgentChatDraftStorageKey(identity);
    const existing = draftEntries.get(key);
    if (existing) {
      existing.taskId = taskId;
      existing.draft = draft;
      return existing;
    }

    const entry = createEntry(identity, taskId, draft);
    draftEntries.set(key, entry);
    return entry;
  };

  const scheduleEntryFlush = (entry: DraftMemoryEntry): void => {
    if (entry.isFlushing) return;

    if (entry.cancelMaxFlush === null) {
      entry.cancelMaxFlush = scheduleDraftTask(() => {
        void flush(entry.identity);
      }, MAX_WAIT_MS);
    }

    entry.cancelTrailingFlush?.();
    entry.cancelTrailingFlush = scheduleDraftTask(() => {
      void flush(entry.identity);
    }, TRAILING_WAIT_MS);
  };

  const persistEntrySnapshot = async (entry: DraftMemoryEntry): Promise<void> => {
    const key = toAgentChatDraftStorageKey(entry.identity);
    const { version, draft } = entry;
    const added: string[] = [];
    const saved = new Map<
      DeviceFileReference | NonNullable<AgentChatComposerAttachment["source"]>,
      string
    >();
    const attachments: AgentChatComposerAttachment[] = [];
    try {
      for (const attachment of draft.attachments ?? []) {
        if (attachment.path) {
          attachments.push(attachment);
          continue;
        }
        const source = attachment.file ?? attachment.source;
        let id = source ? entry.savedFiles.get(source) : undefined;
        if (!id) {
          // Keep memory bounded. A draft can change while the device writes a file.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          const record = await files.save(key, attachment);
          id = record.id;
          added.push(id);
          if (readEntry(entry.identity) !== entry) return;
        }
        if (source) saved.set(source, id);
        attachments.push({ ...attachment, deviceFileId: id });
      }
      const result = writeAgentChatDraftToStorage({
        storage,
        identity: entry.identity,
        taskId: entry.taskId,
        draft: { ...draft, attachments },
        beforeRemove: () => retainDraftFiles(draft, reportPersistenceError),
        updatedAt: now().toISOString(),
      });
      if (result.status === "oversized") {
        entry.savedFiles.clear();
        throw new ChatDraftTooLargeError(result.byteLength);
      }
      if (result.status === "unpersistable_attachments")
        throw new Error("Message draft has a missing file. Add it again.");
      added.length = 0;
      entry.savedFiles = saved;
      entry.persistedVersion = version;
    } finally {
      for (const id of added) files.remove(key, id);
    }
  };

  const cleanupExpired = (): void => {
    cleanupExpiredDraftStorage({ storage, now: now() });
  };

  const cleanupExpiredOnce = (): void => {
    if (didRunExpiredCleanup) {
      return;
    }
    didRunExpiredCleanup = true;
    try {
      cleanupExpired();
    } catch (error) {
      reportPersistenceError(
        error instanceof Error
          ? error
          : new Error("Failed to clean expired message drafts from storage.", { cause: error }),
      );
    }
  };

  /** Moves the draft of a session, saved before the identity named the runner, to its new key. */
  const moveLegacyDraft = (identity: AgentChatDraftSessionIdentity): void => {
    try {
      moveLegacyAgentChatDraft({ storage, identity, now: now() });
    } catch (error) {
      reportPersistenceError(error);
    }
  };

  const clear: AgentChatDraftStore["clear"] = (identity, options) => {
    const key = toAgentChatDraftStorageKey(identity);
    const entry = draftEntries.get(key);
    if (
      options?.onlyIfVersion !== undefined &&
      options.onlyIfVersion !== null &&
      entry &&
      entry.userVersion !== options.onlyIfVersion
    ) {
      return false;
    }

    if (options?.throwOnStorageError) {
      removeAgentChatDraftFromStorage({ storage, identity });
      if (entry) {
        clearEntryTimers(entry);
        draftEntries.delete(key);
      }
      clearListeners.get(key)?.forEach((listener) => listener());
      return true;
    }

    if (entry) {
      clearEntryTimers(entry);
      draftEntries.delete(key);
    }

    try {
      removeAgentChatDraftFromStorage({ storage, identity });
    } catch (error) {
      reportPersistenceError(error);
    }

    clearListeners.get(key)?.forEach((listener) => listener());
    return true;
  };

  const flush = (identity: AgentChatDraftIdentity): Promise<void> => {
    const entry = readEntry(identity);
    if (!entry) {
      return Promise.resolve();
    }

    if (entry.isFlushing) return entry.flushPromise ?? Promise.resolve();

    clearEntryTimers(entry);
    entry.isFlushing = true;
    const userVersion = entry.userVersion;
    const flushPromise = persistEntrySnapshot(entry)
      .then(() => {
        entry.saveError = null;
      })
      .catch((error) => {
        entry.saveError = error instanceof Error ? error : new Error(String(error));
        reportPersistenceError(error);
      })
      .finally(() => {
        if (readEntry(entry.identity) !== entry) {
          return;
        }
        entry.isFlushing = false;
        entry.flushPromise = null;
        const hasNewUserChanges = entry.userVersion !== userVersion;
        if (entry.saveError) {
          if (hasNewUserChanges) {
            scheduleEntryFlush(entry);
          }
          return;
        }
        if (entry.version !== entry.persistedVersion) {
          scheduleEntryFlush(entry);
        }
      });

    entry.flushPromise = flushPromise;
    return flushPromise;
  };

  const isUnsaved = (entry: DraftMemoryEntry): boolean =>
    entry.isFlushing || entry.version !== entry.persistedVersion;

  const saveAll = async (): Promise<void> => {
    const unsaved = [...draftEntries.values()].filter(isUnsaved);
    await Promise.all(unsaved.map((entry) => flush(entry.identity)));
    await files.settled();
    const failed = unsaved.filter(
      (entry) => readEntry(entry.identity) === entry && isUnsaved(entry),
    );
    const [first] = failed;
    if (!first) return;
    const drafts = failed.length === 1 ? "a message draft" : `${failed.length} message drafts`;
    const reason = first.saveError?.message ?? "The draft changed while it was saved. Try again.";
    throw new Error(`Could not save ${drafts}. ${reason}`, { cause: first.saveError });
  };

  const hydrate = (
    identity: AgentChatDraftIdentity,
    taskId: string | null,
  ): AgentChatComposerDraft => {
    const existing = readEntry(identity);
    if (existing) {
      existing.taskId = taskId;
      return existing.draft;
    }

    let awaitingRunner = false;
    if ("runnerId" in identity) {
      const legacy = isLegacyRunner(identity.runnerId);
      awaitingRunner = legacy === undefined;
      if (legacy) moveLegacyDraft(identity);
    }
    cleanupExpiredOnce();

    let draft: AgentChatComposerDraft | undefined;
    try {
      const result = readAgentChatDraftFromStorage({ storage, identity, now: now() });
      if (result.status === "restored") {
        draft = result.value.draft;
        const key = toAgentChatDraftStorageKey(identity);
        if (draft.attachments)
          draft.attachments = draft.attachments.map((item) =>
            item.path && "newSessionDraftId" in identity
              ? { ...item, legacyPath: true }
              : files.restore(key, item),
          );
      }
    } catch (error) {
      reportPersistenceError(error);
    }

    // Keep a stable snapshot without caching a missing draft until we know who owns the old key.
    if (!draft && awaitingRunner) return pendingDraft;
    draft ??= createEmptyComposerDraft();
    const entry = createEntry(identity, taskId, draft);
    // A draft can return to the same workspace after its old files were removed.
    // Reuse only the file IDs saved for this entry.
    for (const { source, deviceFileId } of draft.attachments ?? []) {
      if (source && deviceFileId) entry.savedFiles.set(source, deviceFileId);
    }
    draftEntries.set(toAgentChatDraftStorageKey(identity), entry);
    return draft;
  };

  const set = (
    identity: AgentChatDraftIdentity,
    taskId: string | null,
    draft: AgentChatComposerDraft,
  ): number => {
    const entry = upsertEntry(identity, taskId, draft);
    entry.version += 1;
    entry.userVersion = ++userVersion;
    scheduleEntryFlush(entry);
    changeListeners.get(toAgentChatDraftStorageKey(identity))?.forEach((listener) => listener());
    return entry.userVersion;
  };

  return {
    hydrate,
    set,
    update: (identity, taskId, updater) => {
      const current = hydrate(identity, taskId);
      const next = updater(current);
      if (!next || next === current) return false;
      set(identity, taskId, next);
      return true;
    },
    readVersion: (identity) => readEntry(identity)?.userVersion ?? null,
    subscribeChanged: (identity, onChange) => {
      const key = toAgentChatDraftStorageKey(identity);
      const listeners = changeListeners.get(key) ?? new Set();
      listeners.add(onChange);
      changeListeners.set(key, listeners);
      return () => {
        listeners.delete(onChange);
        if (listeners.size === 0) changeListeners.delete(key);
      };
    },
    subscribeCleared: (identity, onClear) => {
      const key = toAgentChatDraftStorageKey(identity);
      const listeners = clearListeners.get(key) ?? new Set();
      listeners.add(onClear);
      clearListeners.set(key, listeners);
      return () => {
        listeners.delete(onClear);
        if (listeners.size === 0) clearListeners.delete(key);
      };
    },
    clear,
    flush,
    clearForTargets: (targets) => {
      const uniqueIdentities = new Map<string, AgentChatDraftSessionIdentity>();
      for (const target of targets) {
        uniqueIdentities.set(toAgentChatDraftStorageKey(target), {
          workspaceId: target.workspaceId,
          runnerId: target.runnerId,
          externalSessionId: target.externalSessionId,
          runtimeKind: target.runtimeKind,
          workingDirectory: target.workingDirectory,
        });
      }

      const errors: Error[] = [];
      for (const identity of uniqueIdentities.values()) {
        try {
          clear(identity, { throwOnStorageError: true });
        } catch (error) {
          errors.push(error instanceof Error ? error : new Error(String(error)));
        }
      }

      if (errors.length > 0) {
        throw new Error(`Failed to clean ${errors.length} message draft storage key(s).`, {
          cause: errors[0],
        });
      }
    },
    cleanupExpired,
    saveAll,
    dispose: async () => {
      const current = [...draftEntries.values()];
      for (const entry of current) clearEntryTimers(entry);
      await Promise.all(current.map((entry) => entry.flushPromise));
      for (const entry of current) clearEntryTimers(entry);
      await files.settled();
    },
  };
};
