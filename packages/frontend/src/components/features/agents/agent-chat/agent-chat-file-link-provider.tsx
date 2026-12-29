import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { taskWorktreeQueryOptions } from "@openducktor/frontend-core/queries/build-runtime";
import {
  refreshLinkedFilePreview,
  resolvedPathQueryOptions,
} from "@openducktor/frontend-core/queries/filesystem";
import { LocalImageRunnerContext } from "@openducktor/frontend-core/queries/local-image-runner";
import { ChatFileLinkContext, type ChatFileLinkOwner } from "./agent-chat-file-link-context";
import { canonicalPathQueryOptions } from "@openducktor/frontend-core/queries/git";
import {
  isWindowsChatPath,
  parseChatFileLink,
  resolveChatFileLink,
} from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import {
  type FileActionTarget,
  fileActionTarget,
} from "@/features/file-actions/file-action-target";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import {
  FloatingFileMenu,
  FloatingFileReasonMenu,
} from "@/features/file-actions/floating-file-menu";
import type { ViewportBox } from "@/lib/link-open";

/** The facts that find the files of a link. A change makes each pending request and menu stale. */
type LinkOwnerIdentity = Pick<
  ChatFileLinkOwner,
  "workspaceId" | "runnerId" | "repoPath" | "ownerKey"
> & {
  taskId: string | null;
  workingDirectory: string | null;
};

type LinkMenu = {
  /** The owner of the chat when the menu opened. */
  identity: LinkOwnerIdentity;
  href: string;
  trigger: HTMLElement;
  anchor: ViewportBox;
};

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
  const workspaceSession = owner.workspaceSession;
  const isWorkspace = owner.kind === "workspace";
  const generation = useRef(0);
  const identity = useMemo<LinkOwnerIdentity>(
    () => ({ workspaceId, runnerId, repoPath, taskId, workingDirectory, ownerKey }),
    [workspaceId, runnerId, repoPath, taskId, workingDirectory, ownerKey],
  );
  const activeIdentity = useRef<LinkOwnerIdentity | null>(null);
  useLayoutEffect(() => {
    activeIdentity.current = identity;
    generation.current += 1;
    return () => {
      activeIdentity.current = null;
      generation.current += 1;
    };
  }, [identity]);
  /**
   * Finds the file of a link, as a left-click and each menu action do. It returns null when the
   * request is no longer current, and it throws with the reason that the user sees.
   */
  const resolveLink = useCallback(
    async (href: string, isCurrent: () => boolean): Promise<FileActionTarget | null> => {
      const destination = parseChatFileLink(href);
      if (destination.kind === "invalid") throw new Error(destination.message);
      if (destination.kind !== "path") return null;
      if (!runnerId) throw new Error("The workspace directory is unavailable.");
      if (destination.absolute) {
        const path = await queryClient.fetchQuery(
          canonicalPathQueryOptions(runnerId, destination.path),
        );
        if (!isCurrent()) return null;
        const rootPath = workingDirectory
          ? await queryClient.fetchQuery(resolvedPathQueryOptions(runnerId, workingDirectory))
          : null;
        if (!isCurrent()) return null;
        const result = resolveChatFileLink(
          { ...destination, path },
          rootPath,
          isWorkspace ? "workspace" : "task",
        );
        if (result.kind === "invalid") throw new Error(result.message);
        return result.kind === "file"
          ? fileActionTarget(runnerId, result.file, workspaceSession)
          : null;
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
        if (!isCurrent()) return null;
        if (!worktree) throw new Error("The Task's Build Worktree is unavailable.");
        root = worktree.workingDirectory;
      }
      const rootPath = await queryClient.fetchQuery(canonicalPathQueryOptions(runnerId, root));
      if (!isCurrent()) return null;
      let result = resolveChatFileLink(destination, rootPath, isWorkspace ? "workspace" : "task");
      if (result.kind === "file" && result.file.access === "local") {
        // A symlink can change both the parent directory and file name.
        const path = await queryClient.fetchQuery(
          canonicalPathQueryOptions(runnerId, `${rootPath}/${destination.path}`),
        );
        if (!isCurrent()) return null;
        result = resolveChatFileLink(
          { ...destination, path, absolute: true },
          rootPath,
          isWorkspace ? "workspace" : "task",
        );
      }
      if (result.kind === "invalid") throw new Error(result.message);
      return result.kind === "file"
        ? fileActionTarget(runnerId, result.file, workspaceSession)
        : null;
    },
    [
      isWorkspace,
      queryClient,
      workspaceId,
      runnerId,
      repoPath,
      taskId,
      workingDirectory,
      workspaceSession,
    ],
  );
  const openFile = useCallback(
    (href: string, trigger: HTMLElement) => {
      if (activeIdentity.current !== identity) return;
      const request = ++generation.current;
      void (async () => {
        try {
          const target = await resolveLink(href, () => request === generation.current);
          if (!target) return;
          refreshLinkedFilePreview(queryClient, target);
          onSelectFile(target.file, trigger);
        } catch (error) {
          if (request === generation.current)
            toast.error(`Cannot open file: ${href}`, { description: errorMessage(error) });
        }
      })();
    },
    [identity, onSelectFile, queryClient, resolveLink],
  );
  const [linkMenu, setLinkMenu] = useState<LinkMenu | null>(null);
  const openMenu = useCallback(
    (href: string, trigger: HTMLElement, anchor: ViewportBox) => {
      setLinkMenu({ identity, href, trigger, anchor });
    },
    [identity],
  );
  // The provider stays mounted with its kept view, so a hidden view closes its menu without
  // moving focus back into it. A menu of another owner closes too.
  useOnSessionViewHide(() => setLinkMenu(null));
  if (linkMenu !== null && linkMenu.identity !== identity) setLinkMenu(null);
  const menuTrigger = linkMenu?.trigger ?? null;
  const closeMenu = useCallback(() => {
    setLinkMenu(null);
    if (menuTrigger?.isConnected) menuTrigger.focus({ preventScroll: true });
  }, [menuTrigger]);
  const directory = workingDirectory ?? repoPath;
  const relativePathsAreWindows = directory !== null && isWindowsChatPath(directory);
  const links = useMemo(
    () => ({ runnerId, openFile, openMenu, relativePathsAreWindows }),
    [runnerId, openFile, openMenu, relativePathsAreWindows],
  );
  const menuDestination = linkMenu ? parseChatFileLink(linkMenu.href) : null;
  let menu: ReactNode = null;
  if (linkMenu && menuDestination?.kind === "invalid") {
    menu = (
      <FloatingFileReasonMenu
        anchor={linkMenu.anchor}
        label={`Actions for ${linkMenu.href}`}
        reason={menuDestination.message}
        onClose={closeMenu}
      />
    );
  } else if (linkMenu && menuDestination?.kind === "path") {
    menu = (
      <FloatingFileMenu
        anchor={linkMenu.anchor}
        label={`Actions for ${linkMenu.href}`}
        source={{
          kind: "link",
          runnerId,
          resolve: async () => {
            const target = await resolveLink(
              linkMenu.href,
              () => activeIdentity.current === identity,
            );
            if (!target) throw new Error("The chat changed. Open the menu again.");
            return target;
          },
        }}
        onClose={closeMenu}
      />
    );
  }
  return (
    <ChatFileLinkContext value={links}>
      <LocalImageRunnerContext value={runnerId}>{children}</LocalImageRunnerContext>
      {menu}
    </ChatFileLinkContext>
  );
}
