import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { perConnection } from "@openducktor/frontend-core/lib/per-connection";
import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { useSyncExternalStore } from "react";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import {
  createFileEditorStore,
  type FileEditorStore,
  leavePolicyOf,
  type TaskExecutionFilePreviewLeavePolicy,
} from "@/components/features/agents/file-preview/file-editor-state";

type FileTabScroll = { top: number; left: number };

/** The state of a file tab that the panels and the leave checks read. */
export type FileTabState = {
  file: ChatLinkedFile;
  leavePolicy: TaskExecutionFilePreviewLeavePolicy;
  /** The unsaved edits of the file, or null when the file has none. */
  draft: ArchiveFileDraft | null;
  /** When the user last changed the draft, for Keep editing. */
  editedAt: number | null;
};

/** The editor state of one file tab, which every view of the tab shares. */
type FileTabEditor = {
  store: FileEditorStore;
  /** The background copy of the draft of a chat file, for a chat archive. */
  archiveDraftRef: { current: ArchiveFileDraft | null };
};

/**
 * Keeps the editor state of the open file tabs of each task and chat, for one client connection.
 * Each file tab has one state, so a view that mounts again, such as after a move to the other
 * panel, and a save that ends after its view left, use the same state.
 */
export type FileTabRegistry = {
  /** Tells the listener when a leave policy or a discard count changes, not on each edit. */
  subscribe: (listener: () => void) => () => void;
  /** The editor of a file tab. The first call creates it. */
  editor: (ownerKey: string, file: ChatLinkedFile) => FileTabEditor;
  read: (ownerKey: string, fileKey: string) => FileTabState | null;
  /** The scroll place of a file. It changes often, so it tells no listener. */
  readScroll: (ownerKey: string, fileKey: string) => FileTabScroll | null;
  reportScroll: (ownerKey: string, fileKey: string, scroll: FileTabScroll) => void;
  /** The files of an owner that match `includes`, the last edited first. */
  states: (ownerKey: string, includes?: (file: ChatLinkedFile) => boolean) => FileTabState[];
  /** Tells whether a file of an owner has unsaved edits or a running save. */
  hasUnsavedFiles: (ownerKey: string) => boolean;
  /**
   * Keeps only the files that the layout of the owner still has. A save of a closed tab that
   * ends later changes only the state of its old editor, which the registry no longer has.
   */
  retain: (ownerKey: string, fileKeys: ReadonlySet<string>) => void;
  /**
   * Drops the edits of the files of an owner, and counts one discard. A view key holds the count,
   * so each view mounts again from the file on disk, without its undo history.
   */
  discard: (ownerKey: string, fileKeys: readonly string[]) => void;
  discardCount: (ownerKey: string) => number;
  removeOwners: (ownerKeys: readonly string[]) => void;
};

const POLICY_ORDER: readonly TaskExecutionFilePreviewLeavePolicy[] = ["defer", "confirm", "allow"];

/** The policy of a group of files: a running save first, then unsaved edits. */
export const combinedLeavePolicy = (
  states: readonly Pick<FileTabState, "leavePolicy">[],
): TaskExecutionFilePreviewLeavePolicy =>
  POLICY_ORDER.find((policy) => states.some((state) => state.leavePolicy === policy)) ?? "allow";

type Entry = FileTabEditor & {
  file: ChatLinkedFile;
  leavePolicy: TaskExecutionFilePreviewLeavePolicy;
  scroll: FileTabScroll | null;
  unsubscribe: () => void;
};

export const unsavedFileStates = (states: readonly FileTabState[]): FileTabState[] =>
  states.filter((state) => state.leavePolicy !== "allow");

export const createFileTabRegistry = (): FileTabRegistry => {
  const owners = new Map<string, Map<string, Entry>>();
  const discards = new Map<string, number>();
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of listeners) listener();
  };
  const stateOf = ({ file, store, leavePolicy }: Entry): FileTabState => ({
    file,
    leavePolicy,
    draft: store.draft(),
    editedAt: store.editedAt(),
  });
  const drop = (entries: Map<string, Entry>, key: string): void => {
    entries.get(key)?.unsubscribe();
    entries.delete(key);
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    editor: (ownerKey, file) => {
      let entries = owners.get(ownerKey);
      if (!entries) {
        entries = new Map();
        owners.set(ownerKey, entries);
      }
      const key = taskExecutionSelectedFileKey(file);
      let entry = entries.get(key);
      if (!entry) {
        const store = createFileEditorStore();
        const created: Entry = {
          file,
          store,
          archiveDraftRef: { current: null },
          leavePolicy: leavePolicyOf(store.get()),
          scroll: null,
          unsubscribe: () => {},
        };
        // Each edit changes the store, but the listeners only read the leave policy.
        created.unsubscribe = store.subscribe(() => {
          const leavePolicy = leavePolicyOf(store.get());
          if (leavePolicy === created.leavePolicy) return;
          created.leavePolicy = leavePolicy;
          emit();
        });
        entries.set(key, created);
        entry = created;
      }
      return entry;
    },
    read: (ownerKey, fileKey) => {
      const entry = owners.get(ownerKey)?.get(fileKey);
      return entry ? stateOf(entry) : null;
    },
    readScroll: (ownerKey, fileKey) => owners.get(ownerKey)?.get(fileKey)?.scroll ?? null,
    reportScroll: (ownerKey, fileKey, scroll) => {
      const entry = owners.get(ownerKey)?.get(fileKey);
      if (entry) entry.scroll = scroll;
    },
    states: (ownerKey, includes) =>
      [...(owners.get(ownerKey)?.values() ?? [])]
        .filter((entry) => !includes || includes(entry.file))
        .map(stateOf)
        .sort((left, right) => (right.editedAt ?? 0) - (left.editedAt ?? 0)),
    hasUnsavedFiles: (ownerKey) =>
      [...(owners.get(ownerKey)?.values() ?? [])].some((entry) => entry.leavePolicy !== "allow"),
    retain: (ownerKey, fileKeys) => {
      const entries = owners.get(ownerKey);
      if (!entries) return;
      let changed = false;
      for (const key of entries.keys()) {
        if (fileKeys.has(key)) continue;
        drop(entries, key);
        changed = true;
      }
      if (changed) emit();
    },
    discard: (ownerKey, fileKeys) => {
      const entries = owners.get(ownerKey);
      for (const key of fileKeys) {
        const entry = entries?.get(key);
        if (!entry) continue;
        entry.archiveDraftRef.current = null;
        entry.store.dispatch({ type: "reset" });
      }
      discards.set(ownerKey, (discards.get(ownerKey) ?? 0) + 1);
      emit();
    },
    discardCount: (ownerKey) => discards.get(ownerKey) ?? 0,
    removeOwners: (ownerKeys) => {
      for (const ownerKey of ownerKeys) {
        const entries = owners.get(ownerKey);
        for (const entry of entries?.values() ?? []) entry.unsubscribe();
        owners.delete(ownerKey);
        discards.delete(ownerKey);
      }
      emit();
    },
  };
};

/** The file tab registry of the host of a client connection. */
export const fileTabRegistryOf = perConnection(() => createFileTabRegistry());

/** The file tab registry of the selected host. */
export const useFileTabRegistry = (): FileTabRegistry => fileTabRegistryOf(useClientConnection());

/** Tells whether a file tab of an owner has unsaved edits or a running save. */
export const useFileTabHasUnsavedEdits = (
  ownerKey: string | null,
  fileKey: string | null,
): boolean => {
  const registry = useFileTabRegistry();
  const read = (): boolean =>
    ownerKey !== null &&
    fileKey !== null &&
    (registry.read(ownerKey, fileKey)?.leavePolicy ?? "allow") !== "allow";
  return useSyncExternalStore(registry.subscribe, read, read);
};

/** Tells whether any file tab of an owner has unsaved edits or a running save. */
export const useOwnerHasUnsavedFiles = (ownerKey: string | null): boolean => {
  const registry = useFileTabRegistry();
  const read = (): boolean => ownerKey !== null && registry.hasUnsavedFiles(ownerKey);
  return useSyncExternalStore(registry.subscribe, read, read);
};

/** The discard count of an owner. File views mount again when it grows. */
export const useFileTabDiscardCount = (ownerKey: string | null): number => {
  const registry = useFileTabRegistry();
  const read = (): number => (ownerKey === null ? 0 : registry.discardCount(ownerKey));
  return useSyncExternalStore(registry.subscribe, read, read);
};
