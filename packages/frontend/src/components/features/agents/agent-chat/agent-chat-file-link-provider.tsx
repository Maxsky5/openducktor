import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { taskWorktreeQueryOptions } from "@openducktor/frontend-core/queries/build-runtime";
import { resolvedPathQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import { ChatFileLinkContext, type ChatFileLinkOwner } from "./agent-chat-file-link-context";
import { canonicalPathQueryOptions } from "@openducktor/frontend-core/queries/git";
import {
  type ChatLinkedFile,
  isWindowsChatPath,
  parseChatFileLink,
  resolveChatFileLink,
} from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { fileActionTarget } from "@/features/file-actions/file-action-target";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import {
  type FileMenuAnchor,
  FloatingFileMenu,
  FloatingFileReasonMenu,
} from "@/features/file-actions/floating-file-menu";

/** The facts that find the files of a link. A change makes each pending request and menu stale. */
type LinkOwnerIdentity = Pick<
  ChatFileLinkOwner,
  "workspaceId" | "runnerId" | "repoPath" | "ownerKey"
> & {
  taskId: string | null;
  workingDirectory: string | null;
};

type LinkMenu = {
  /** Grows with each open, so a new open places the menu again. */
  id: number;
  /** The owner of the chat when the menu opened. */
  identity: LinkOwnerIdentity;
  href: string;
  trigger: HTMLElement;
  anchor: FileMenuAnchor;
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
    async (href: string, isCurrent: () => boolean): Promise<ChatLinkedFile | null> => {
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
        return result.kind === "file" ? result.file : null;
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
      return result.kind === "file" ? result.file : null;
    },
    [isWorkspace, queryClient, workspaceId, runnerId, repoPath, taskId, workingDirectory],
  );
  const openFile = useCallback(
    (href: string, trigger: HTMLElement) => {
      if (activeIdentity.current !== identity) return;
      const request = ++generation.current;
      void (async () => {
        try {
          const file = await resolveLink(href, () => request === generation.current);
          if (file) onSelectFile(file, trigger);
        } catch (error) {
          if (request === generation.current)
            toast.error(`Cannot open file: ${href}`, { description: errorMessage(error) });
        }
      })();
    },
    [identity, onSelectFile, resolveLink],
  );
  const [linkMenu, setLinkMenu] = useState<LinkMenu | null>(null);
  const openMenu = useCallback(
    (href: string, trigger: HTMLElement) => {
      const { x, y, width, height } = trigger.getBoundingClientRect();
      setLinkMenu((current) => ({
        id: (current?.id ?? 0) + 1,
        identity,
        href,
        trigger,
        anchor: { x, y, width, height },
      }));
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
    () => ({ openFile, openMenu, relativePathsAreWindows }),
    [openFile, openMenu, relativePathsAreWindows],
  );
  const menuDestination = linkMenu ? parseChatFileLink(linkMenu.href) : null;
  return (
    <ChatFileLinkContext value={links}>
      {children}
      {linkMenu && menuDestination?.kind === "invalid" ? (
        <FloatingFileReasonMenu
          anchor={linkMenu.anchor}
          label={`Actions for ${linkMenu.href}`}
          reason={menuDestination.message}
          onClose={closeMenu}
        />
      ) : linkMenu && menuDestination?.kind === "path" ? (
        <FloatingFileMenu
          // Each open places the menu at its link, also at a second link with the same address.
          key={linkMenu.id}
          anchor={linkMenu.anchor}
          label={`Actions for ${linkMenu.href}`}
          source={{
            kind: "link",
            resolve: async () => {
              const file = await resolveLink(
                linkMenu.href,
                () => activeIdentity.current === identity,
              );
              if (!file) throw new Error("The chat changed. Open the menu again.");
              // `resolveLink` already failed without a runner, with the reason of a left-click.
              if (!runnerId) throw new Error("The workspace directory is unavailable.");
              return fileActionTarget(runnerId, file, workspaceSession);
            },
          }}
          onClose={closeMenu}
        />
      ) : null}
    </ChatFileLinkContext>
  );
}
