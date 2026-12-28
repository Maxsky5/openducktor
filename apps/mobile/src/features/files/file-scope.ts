import type { ChatFileScope } from "@openducktor/contracts";
import {
  chatLinkedFilePaths,
  resolveChatFilePath,
} from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import type { WorkOwner } from "@/features/work-owner/work-owner-context";

export const resolveFileScreenLink = (
  path: string,
  kind: WorkOwner["ref"]["kind"],
  {
    workingDirectory,
    workingDirectoryPending,
  }: Pick<WorkOwner["git"], "workingDirectory" | "workingDirectoryPending">,
) => {
  if (!workingDirectory && workingDirectoryPending) return null;
  const resolve = (target: string) =>
    resolveChatFilePath(target, workingDirectory, kind === "task" ? "task" : "workspace");
  const link = resolve(path);
  if (link.kind !== "file" || link.file.access !== "local") return link;
  // A symlink can change both the directory and the name used by the viewer and Share.
  return { kind: "canonicalize", path: chatLinkedFilePaths(link.file).fullPath, resolve } as const;
};

/**
 * The scope of the file reads of a work owner. A chat names itself, so the host checks that the
 * files are in its saved directory, as on desktop. A task reads its worktree with no scope.
 */
export const fileScopeOf = (owner: WorkOwner): ChatFileScope | undefined =>
  owner.ref.kind === "chat" && owner.record
    ? {
        kind: "chat",
        session: { workspaceId: owner.workspace.workspaceId, sessionId: owner.record.id },
      }
    : undefined;
