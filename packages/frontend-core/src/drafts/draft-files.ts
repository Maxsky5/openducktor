import { LOCAL_ATTACHMENT_BYTE_LIMIT } from "@openducktor/contracts";
import { errorMessage } from "../lib/errors";
import type { ClientStorage } from "../platform/client-storage";
import {
  deviceFileKey,
  type DeviceFileStore,
  type DeviceFileReference,
} from "../platform/device-file";
import type {
  AgentChatComposerAttachment,
  AgentChatComposerDraft,
} from "./agent-chat-composer-draft";
import { isAgentChatDraftStorageKey, storedDeviceFileIds } from "./agent-chat-draft-storage";

export type DraftDeviceFiles = { store: DeviceFileStore; serverId: () => Promise<string> };

export const loadDraftFile = async (attachment: AgentChatComposerAttachment) => {
  const file = attachment.file ?? (await attachment.source?.read());
  if (!file) throw new Error(`Add "${attachment.name}" again. The device file is missing.`);
  if (file.size > LOCAL_ATTACHMENT_BYTE_LIMIT)
    throw new Error(`"${attachment.name}" exceeds the 32 MiB file limit.`);
  return file;
};

/** Begin reading the active draft before cleanup releases the files under its old storage key. */
export function retainDraftFiles(draft: AgentChatComposerDraft, report: (error: Error) => void) {
  for (const { source } of draft.attachments ?? []) {
    if (source) void source.read().catch(report);
  }
}

export function createDraftFiles(
  base: ClientStorage,
  { store, serverId }: DraftDeviceFiles,
  report: (error: Error) => void,
) {
  const key = async (draft: string, id: string) => deviceFileKey(await serverId(), draft, id);
  const pending = new Set<Promise<void>>();
  const reads = new Map<string, Promise<DeviceFileReference>>();
  const remove = (draft: string, id: string) => {
    const reading = reads.get(id);
    const task = Promise.resolve(reading)
      .then(() => key(draft, id))
      .then((name) => store.remove(name))
      .catch((cause) =>
        report(new Error(`Could not remove a draft file. ${errorMessage(cause)}`, { cause })),
      );
    pending.add(task);
    void task.then(() => pending.delete(task));
  };
  const known = new Map<string, string[]>();
  const ids = (draft: string) =>
    known.get(draft) ??
    (isAgentChatDraftStorageKey(draft) ? storedDeviceFileIds(base.getItem(draft)) : []);
  // Commit metadata first. On a storage failure the previous draft still needs its bytes.
  const storage: ClientStorage = {
    get length() {
      return base.length;
    },
    getItem: (name) => {
      const value = base.getItem(name);
      if (isAgentChatDraftStorageKey(name)) known.set(name, storedDeviceFileIds(value));
      return value;
    },
    key: (index) => base.key(index),
    removeItem: (draft) => {
      const prior = ids(draft);
      base.removeItem(draft);
      known.set(draft, []);
      for (const id of prior) remove(draft, id);
    },
    setItem: (draft, value) => {
      const prior = ids(draft);
      base.setItem(draft, value);
      const next = storedDeviceFileIds(value);
      known.set(draft, next);
      if (!prior.length) return;
      const keep = new Set(next);
      for (const id of prior) if (!keep.has(id)) remove(draft, id);
    },
  };
  const restore = (
    draftKey: string,
    attachment: AgentChatComposerAttachment,
  ): AgentChatComposerAttachment => {
    const { deviceFileId: id } = attachment;
    if (!id) return attachment;
    let loading: Promise<DeviceFileReference> | undefined;
    const read = () => {
      if (loading) return loading;
      loading = key(draftKey, id)
        .then((name) => store.read(name, attachment))
        .catch((cause) => {
          loading = undefined;
          throw new Error(
            `Could not read "${attachment.name}" from this device. ${errorMessage(cause)} Retry or add the file again.`,
            { cause },
          );
        })
        .finally(() => reads.delete(id));
      reads.set(id, loading);
      return loading;
    };
    return { ...attachment, source: { draftKey, read } };
  };
  const save = async (draft: string, attachment: AgentChatComposerAttachment) => {
    const file = await loadDraftFile(attachment);
    const id = crypto.randomUUID();
    try {
      await store.write(await key(draft, id), file);
    } catch (cause) {
      throw new Error(
        `Could not save "${attachment.name}" on this device. ${errorMessage(cause)}`,
        { cause },
      );
    }
    return { file, id };
  };
  return { storage, restore, save, remove, settled: () => Promise.all(pending) };
}

/** Remove bytes before dropping the saved host and its draft metadata. This also works offline. */
export async function removeHostDraftFiles(
  storage: ClientStorage,
  serverId: string,
  store: DeviceFileStore,
) {
  const removals: Promise<void>[] = [];
  for (let index = 0; index < storage.length; index++) {
    const draft = storage.key(index);
    if (!draft || !isAgentChatDraftStorageKey(draft)) continue;
    for (const id of storedDeviceFileIds(storage.getItem(draft))) {
      removals.push(store.remove(deviceFileKey(serverId, draft, id)));
    }
  }
  await Promise.all(removals);
}
