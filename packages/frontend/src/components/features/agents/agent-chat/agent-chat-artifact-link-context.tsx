import { createContext, use } from "react";
import type { ArtifactSelection } from "@/components/features/task-artifacts/task-artifacts";

/** A saved artifact of a task: a workflow artifact, such as the plan, or a free artifact. */
export type ChatArtifactLinkTarget = {
  taskId: string;
  code: string;
  classification: "workflow" | "free";
};

/** An artifact that the Artifacts tab shows: a workflow artifact by its code, or a free one by its ID. */
export type ShownArtifact = Exclude<ArtifactSelection, { kind: "collection" }>;

export type ChatArtifactLinkOwner = {
  workspaceId: string;
  repoPath: string;
  taskId: string;
  ownerKey: string;
  /** Selects the artifact in the Artifacts tab, and opens the tab. */
  showArtifact: (artifact: ShownArtifact) => void;
};

export const ChatArtifactLinkContext = createContext<
  ((target: ChatArtifactLinkTarget) => Promise<void>) | null
>(null);
export const useChatArtifactLinkAction = () => use(ChatArtifactLinkContext);
