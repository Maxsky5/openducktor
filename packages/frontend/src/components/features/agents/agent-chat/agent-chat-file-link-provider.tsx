import { useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { taskWorktreeQueryOptions } from "@openducktor/frontend-core/queries/build-runtime";
import { resolvedPathQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import { ChatFileLinkContext, type ChatFileLinkOwner } from "./agent-chat-file-link-context";
import { canonicalPathQueryOptions } from "@openducktor/frontend-core/queries/git";
import {
  isWindowsChatPath,
  parseChatFileLink,
  resolveChatFileLink,
} from "@openducktor/frontend-core/sessions/messages/chat-file-link";

export function ChatFileLinkProvider({
  owner,
  children,
}: {
  owner: ChatFileLinkOwner;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const { workspaceId, runnerId, repoPath, ownerKey, onSelectFile } = owner;
  const taskId = owner.taskId ?? null;
  const workingDirectory = owner.workingDirectory ?? null;
  const isWorkspace = owner.kind === "workspace";
  const generation = useRef(0);
  const identity = useMemo(
    () => ({ workspaceId, runnerId, repoPath, taskId, workingDirectory, ownerKey }),
    [workspaceId, runnerId, repoPath, taskId, workingDirectory, ownerKey],
  );
  const activeIdentity = useRef<typeof identity | null>(null);
  useLayoutEffect(() => {
    activeIdentity.current = identity;
    generation.current += 1;
    return () => {
      activeIdentity.current = null;
      generation.current += 1;
    };
  }, [identity]);
  const openFile = useCallback(
    (href: string, trigger: HTMLAnchorElement) => {
      if (activeIdentity.current !== identity) return;
      const request = ++generation.current;
      void (async () => {
        try {
          const destination = parseChatFileLink(href);
          if (destination.kind === "invalid") throw new Error(destination.message);
          if (destination.kind !== "path") return;
          if (!runnerId) throw new Error("The workspace directory is unavailable.");
          if (destination.absolute) {
            const path = await queryClient.fetchQuery(
              canonicalPathQueryOptions(runnerId, destination.path),
            );
            if (request !== generation.current) return;
            const rootPath = workingDirectory
              ? await queryClient.fetchQuery(resolvedPathQueryOptions(runnerId, workingDirectory))
              : null;
            if (request !== generation.current) return;
            const result = resolveChatFileLink(
              { ...destination, path },
              rootPath,
              isWorkspace ? "workspace" : "task",
            );
            if (result.kind === "invalid") throw new Error(result.message);
            if (result.kind === "file") onSelectFile(result.file, trigger);
            return;
          }
          let root = workingDirectory;
          if (isWorkspace) {
            if (!repoPath || !root) throw new Error("The workspace directory is unavailable.");
          } else {
            if (!workspaceId || !repoPath || !taskId)
              throw new Error("The Task's Build Worktree is unavailable.");
            const worktree = await queryClient.fetchQuery(
              taskWorktreeQueryOptions({ workspaceId, taskId }),
            );
            if (request !== generation.current) return;
            if (!worktree) throw new Error("The Task's Build Worktree is unavailable.");
            root = worktree.workingDirectory;
          }
          const rootPath = await queryClient.fetchQuery(canonicalPathQueryOptions(runnerId, root));
          if (request !== generation.current) return;
          let result = resolveChatFileLink(
            destination,
            rootPath,
            isWorkspace ? "workspace" : "task",
          );
          if (result.kind === "file" && result.file.access === "local") {
            // A symlink can change both the parent directory and file name.
            const path = await queryClient.fetchQuery(
              canonicalPathQueryOptions(runnerId, `${rootPath}/${destination.path}`),
            );
            if (request !== generation.current) return;
            result = resolveChatFileLink(
              { ...destination, path, absolute: true },
              rootPath,
              isWorkspace ? "workspace" : "task",
            );
          }
          if (result.kind === "invalid") throw new Error(result.message);
          if (result.kind === "file") onSelectFile(result.file, trigger);
        } catch (error) {
          if (request === generation.current)
            toast.error(`Cannot open file: ${href}`, { description: errorMessage(error) });
        }
      })();
    },
    [
      identity,
      isWorkspace,
      onSelectFile,
      queryClient,
      workspaceId,
      runnerId,
      repoPath,
      taskId,
      workingDirectory,
    ],
  );
  const directory = workingDirectory ?? repoPath;
  const relativePathsAreWindows = directory !== null && isWindowsChatPath(directory);
  const links = useMemo(
    () => ({ openFile, relativePathsAreWindows }),
    [openFile, relativePathsAreWindows],
  );
  return <ChatFileLinkContext value={links}>{children}</ChatFileLinkContext>;
}
