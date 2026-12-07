import { taskArtifactsQueryOptions } from "@openducktor/frontend-core/queries/artifacts";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import {
  ChatArtifactLinkContext,
  type ChatArtifactLinkOwner,
  type ChatArtifactLinkTarget,
} from "./agent-chat-artifact-link-context";

export function ChatArtifactLinkProvider({
  owner,
  children,
}: {
  owner: ChatArtifactLinkOwner | null;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const repoPath = owner?.repoPath ?? null;
  const workspaceId = owner?.workspaceId ?? null;
  const taskId = owner?.taskId ?? null;
  const ownerKey = owner?.ownerKey ?? null;
  const showArtifact = owner?.showArtifact;
  const showAction = useRef(showArtifact);
  useLayoutEffect(() => {
    showAction.current = showArtifact;
  }, [showArtifact]);
  const identity = useMemo(
    () => ({ workspaceId, repoPath, taskId, ownerKey }),
    [workspaceId, repoPath, taskId, ownerKey],
  );
  const activeIdentity = useRef<typeof identity | null>(null);
  const generation = useRef(0);
  useLayoutEffect(() => {
    activeIdentity.current = identity;
    generation.current += 1;
    return () => {
      activeIdentity.current = null;
      generation.current += 1;
    };
  }, [identity]);
  const openArtifact = useCallback(
    async (target: ChatArtifactLinkTarget): Promise<void> => {
      if (activeIdentity.current !== identity) return;
      if (!workspaceId || !repoPath || !taskId || !showAction.current || target.taskId !== taskId) {
        throw new Error("This artifact belongs to another task. Open that task to view it.");
      }
      // The Artifacts tab lists each workflow artifact by its code, so it needs no lookup.
      if (target.classification === "workflow") {
        showAction.current({ kind: "workflow", code: target.code });
        return;
      }
      const request = ++generation.current;
      try {
        const collection = await queryClient.fetchQuery(
          taskArtifactsQueryOptions(queryClient, { workspaceId, repoPath }, taskId),
        );
        if (request !== generation.current) return;
        const artifact = collection.artifacts.find(
          (item) =>
            item.classification === "free" && item.taskId === taskId && item.code === target.code,
        );
        if (!artifact) {
          throw new Error(
            "This artifact is no longer available. Open the Artifacts panel to review it.",
          );
        }
        showAction.current?.({ kind: "artifact", artifactId: artifact.artifactId });
      } catch (error) {
        if (request === generation.current) throw error;
      }
    },
    [identity, queryClient, workspaceId, repoPath, taskId],
  );
  return (
    <ChatArtifactLinkContext value={owner ? openArtifact : null}>
      {children}
    </ChatArtifactLinkContext>
  );
}
