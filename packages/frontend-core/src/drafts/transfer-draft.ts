import type { ClientStorage } from "../platform/client-storage";
import type { DeviceFileReference } from "../platform/device-file";
import type {
  AgentChatComposerAttachment,
  AgentChatComposerDraft,
} from "./agent-chat-composer-draft";
import {
  parseDraftStorageKeyIdentity,
  readAgentChatDraftFromStorage,
  type AgentChatDraftSessionIdentity,
} from "./agent-chat-draft-storage";
export type ReadStagedDraft = (
  input: { runnerId: string; path: string },
  item: AgentChatComposerAttachment,
) => Promise<DeviceFileReference>;
export function stagedDraftFile(
  key: string,
  item: AgentChatComposerAttachment,
  runnerId: string | undefined,
  readStaged?: ReadStagedDraft,
): AgentChatComposerAttachment {
  const { path, deviceFileId: _id, ...metadata } = item;
  if (!path) return item;
  let file: DeviceFileReference | undefined;
  return {
    ...metadata,
    source: {
      draftKey: key,
      ...(!runnerId && { unverifiedPath: path }),
      read: async () => {
        if (!runnerId)
          throw new Error(
            "Cannot verify the original runner of " + item.name + ". Add this file again.",
          );
        if (!readStaged)
          throw new Error("Reconnect the original runner and retry the attachment " + item.name);
        file ??= await readStaged({ runnerId, path }, item);
        return file;
      },
    },
  };
}

type Entry = { taskId: string | null; userVersion: number; draft: AgentChatComposerDraft };
export function previousTaskDraft(
  target: AgentChatDraftSessionIdentity,
  taskId: string,
  storage: ClientStorage,
  memory: ReadonlyMap<string, Entry>,
  restore: (key: string, item: AgentChatComposerAttachment) => AgentChatComposerAttachment,
  now: Date,
  readStaged?: ReadStagedDraft,
) {
  const keys = new Set(memory.keys());
  for (let i = 0, count = storage.length; i < count; i++) {
    const key = storage.key(i);
    if (key) keys.add(key);
  }
  for (const key of keys) {
    const identity = parseDraftStorageKeyIdentity(key);
    if (
      !identity ||
      !("runnerId" in identity) ||
      identity.runnerId === target.runnerId ||
      identity.workspaceId !== target.workspaceId ||
      identity.runtimeKind !== target.runtimeKind ||
      identity.externalSessionId !== target.externalSessionId
    )
      continue;
    const entry = memory.get(key);
    const saved = entry ? null : readAgentChatDraftFromStorage({ storage, identity, now });
    const old = entry ?? (saved?.status === "restored" ? saved.value : null);
    if (!old || old.taskId !== taskId) continue;
    const attachments = old.draft.attachments?.map((item) => {
      const { deviceFileId: _deviceFileId, path, ...copy } = entry ? item : restore(key, item);
      if (!path) return copy;
      return stagedDraftFile(key, item, identity.runnerId, readStaged);
    });
    return {
      identity,
      userVersion: entry?.userVersion ?? 0,
      draft: { ...old.draft, ...(attachments && { attachments }) },
    };
  }
  return null;
}
