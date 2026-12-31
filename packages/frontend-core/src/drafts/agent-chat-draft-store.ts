import { previousTaskDraft, stagedDraftFile, type ReadStagedDraft } from "./transfer-draft";
import type { ClientStorage } from "../platform/client-storage";
import { memoryDeviceFiles, type DeviceFileReference } from "../platform/device-file";
import { createDraftFiles, retainDraftFiles, type DraftDeviceFiles } from "./draft-files";
import { scheduleTask, type ScheduleTask } from "../lib/scheduling";
import {
  type AgentChatComposerAttachment,
  type AgentChatComposerDraft,
  createEmptyComposerDraft,
} from "./agent-chat-composer-draft";
import { draftHasMeaningfulContent, joinComposerDrafts } from "./agent-chat-composer-message-parts";
import {
  AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES,
  type AgentChatDraftSessionIdentity,
  type AgentChatDraftIdentity,
  type AgentChatMemoryDraftIdentity,
  isMemoryDraft,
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
  readStaged?: ReadStagedDraft;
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
  /**
   * Names the draft of a chat that has no saved draft, such as a task chat without a session. Each
   * composer of the chat gets the same draft. After a move, the chat starts with a new one.
   */
  openMemoryDraft(workspaceId: string, chatKey: string): AgentChatMemoryDraftIdentity;
  /**
   * Gives the draft of `from` to `to`, after the text that `to` has. From then on, `from` names the
   * same draft, so a composer that still shows `from` and one that shows `to` write one draft.
   */
  move(from: AgentChatDraftIdentity, to: AgentChatDraftIdentity): void;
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
  readStaged,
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
  /** The identity that took the draft of each moved identity, by the old key. */
  const movedTo = new Map<string, AgentChatDraftIdentity>();
  const currentOf = (identity: AgentChatDraftIdentity): AgentChatDraftIdentity =>
    movedTo.get(toAgentChatDraftStorageKey(identity)) ?? identity;
  /** The old keys of each draft that took another one. Each typed key reads it. */
  const movedKeys = new Map<string, string[]>();
  const notify = (listeners: Map<string, Set<() => void>>, key: string): void => {
    for (const listenedKey of [key, ...(movedKeys.get(key) ?? [])])
      listeners.get(listenedKey)?.forEach((listener) => listener());
  };
  /** The current draft of each chat without a saved draft, by the key of the chat. */
  const memoryDrafts = new Map<string, AgentChatMemoryDraftIdentity>();
  const closeMemoryDraft = ({ memoryDraftId }: AgentChatMemoryDraftIdentity): void => {
    for (const [chatKey, draft] of memoryDrafts) {
      if (draft.memoryDraftId === memoryDraftId) memoryDrafts.delete(chatKey);
    }
  };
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
    if (entry.flushPromise || isMemoryDraft(entry.identity)) return;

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
    const { identity, version, draft } = entry;
    if (isMemoryDraft(identity)) return;
    const key = toAgentChatDraftStorageKey(identity);
    const added: string[] = [];
    const saved = new Map<
      DeviceFileReference | NonNullable<AgentChatComposerAttachment["source"]>,
      string
    >();
    const attachments: AgentChatComposerAttachment[] = [];
    try {
      for (const attachment of draft.attachments ?? []) {
        if (attachment.source?.unverifiedPath) {
          attachments.push({ ...attachment, path: attachment.source.unverifiedPath });
          continue;
        }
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
        identity,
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

  const cleanupExpiredOnce = (): void => {
    if (didRunExpiredCleanup) {
      return;
    }
    didRunExpiredCleanup = true;
    try {
      cleanupExpiredDraftStorage({ storage, now: now() });
    } catch (error) {
      reportPersistenceError(error);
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

  const clear: AgentChatDraftStore["clear"] = (requested, options) => {
    const identity = currentOf(requested);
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

    try {
      removeAgentChatDraftFromStorage({ storage, identity });
    } catch (error) {
      if (options?.throwOnStorageError) throw error;
      reportPersistenceError(error);
    }
    if (entry) {
      clearEntryTimers(entry);
      draftEntries.delete(key);
    }
    notify(clearListeners, key);
    return true;
  };

  const flush = (identity: AgentChatDraftIdentity): Promise<void> => {
    const entry = readEntry(currentOf(identity));
    if (!entry) {
      return Promise.resolve();
    }

    if (entry.flushPromise) return entry.flushPromise;

    clearEntryTimers(entry);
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
    entry.flushPromise !== null ||
    (entry.version !== entry.persistedVersion && !isMemoryDraft(entry.identity));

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
    requested: AgentChatDraftIdentity,
    taskId: string | null,
  ): AgentChatComposerDraft => {
    const identity = currentOf(requested);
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
              : item.path && "workspaceSessionId" in identity
                ? stagedDraftFile(key, item, undefined, readStaged)
                : files.restore(key, item),
          );
      }
    } catch (error) {
      reportPersistenceError(error);
    }

    if (!draft && taskId && "runnerId" in identity) {
      try {
        const previous = previousTaskDraft(
          identity,
          taskId,
          storage,
          draftEntries,
          files.restore,
          now(),
          readStaged,
        );
        if (previous) {
          const entry = upsertEntry(identity, taskId, previous.draft);
          entry.version++;
          entry.userVersion = ++userVersion;
          void flush(identity).then(() => {
            if (
              !entry.saveError &&
              readEntry(identity) === entry &&
              entry.version === entry.persistedVersion
            )
              clear(previous.identity, { onlyIfVersion: previous.userVersion });
          });
          return entry.draft;
        }
      } catch (error) {
        reportPersistenceError(error);
        return pendingDraft;
      }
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
    requested: AgentChatDraftIdentity,
    taskId: string | null,
    draft: AgentChatComposerDraft,
  ): number => {
    const identity = currentOf(requested);
    if ("workspaceSessionId" in identity && draft.attachments?.some((item) => item.path)) {
      const key = toAgentChatDraftStorageKey(identity);
      draft = {
        ...draft,
        attachments: draft.attachments.map((item) =>
          stagedDraftFile(key, item, identity.sourceRunnerId, readStaged),
        ),
      };
    }
    const entry = upsertEntry(identity, taskId, draft);
    entry.version += 1;
    entry.userVersion = ++userVersion;
    scheduleEntryFlush(entry);
    notify(changeListeners, toAgentChatDraftStorageKey(identity));
    return entry.userVersion;
  };

  const move: AgentChatDraftStore["move"] = (from, to) => {
    const fromKey = toAgentChatDraftStorageKey(from);
    const toKey = toAgentChatDraftStorageKey(to);
    if (fromKey === toKey || movedTo.has(fromKey)) return;
    const taskId = (readEntry(to) ?? readEntry(from))?.taskId ?? null;
    const written = hydrate(from, taskId);
    const existing = hydrate(to, taskId);
    const entry = draftEntries.get(fromKey);
    if (entry) clearEntryTimers(entry);
    draftEntries.delete(fromKey);
    if (isMemoryDraft(from)) closeMemoryDraft(from);
    movedTo.set(fromKey, to);
    movedKeys.set(toKey, [...(movedKeys.get(toKey) ?? []), fromKey]);
    if (draftHasMeaningfulContent(written)) {
      // The removal below also deletes the files of `from`, and the save of `to` reads them later.
      retainDraftFiles(written, reportPersistenceError);
      set(to, taskId, joinComposerDrafts(existing, written));
    } else {
      // A composer that still shows `from` takes the text of `to`, so its next edit keeps that text.
      changeListeners.get(fromKey)?.forEach((listener) => listener());
    }
    try {
      removeAgentChatDraftFromStorage({ storage, identity: from });
    } catch (error) {
      reportPersistenceError(error);
    }
  };

  return {
    hydrate,
    set,
    openMemoryDraft: (workspaceId, chatKey) => {
      const known = memoryDrafts.get(chatKey);
      if (known) return known;
      const identity = { workspaceId, memoryDraftId: crypto.randomUUID() };
      memoryDrafts.set(chatKey, identity);
      return identity;
    },
    move,
    update: (identity, taskId, updater) => {
      const current = hydrate(identity, taskId);
      const next = updater(current);
      if (!next || next === current) return false;
      set(identity, taskId, next);
      return true;
    },
    readVersion: (identity) => readEntry(currentOf(identity))?.userVersion ?? null,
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
      const errors: Error[] = [];
      for (const target of targets) {
        try {
          clear(target, { throwOnStorageError: true });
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
