import type { RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import type { RuntimeReadinessState } from "../../../lib/runtime-readiness";
import type { RuntimeCatalogRef } from "../../../queries/runtime-catalog";
import { toRuntimeWorkingDirectoryRef } from "../../agent-orchestrator/support/session-runtime-ref";
import type { AgentSessionIdentity } from "../../../types/agent-orchestrator";

export type ChatComposerPromptInputRuntime =
  | {
      state: "available";
      scope: "session" | "repo";
      runtimeRef: RuntimeCatalogRef;
    }
  | {
      state: "waiting";
      runtimeKind: RuntimeKind | null;
      message: string;
    }
  | {
      state: "unavailable";
      runtimeKind: RuntimeKind | null;
      error: string;
    };

export type ChatComposerPromptInputRuntimeSource =
  | {
      kind: "repo";
      runtimeKind: RuntimeKind | null;
      runtimeProfileId?: RuntimeProfileId | null | undefined;
    }
  | {
      kind: "session";
      session: AgentSessionIdentity;
      runtimeProfileId?: RuntimeProfileId | null | undefined;
    };

type ResolveChatComposerPromptInputRuntimeArgs = {
  workspaceRepoPath: string | null;
  runtimeReadinessState: RuntimeReadinessState;
  source: ChatComposerPromptInputRuntimeSource;
};

const runtimeWaitingMessage = "File search is unavailable until the runtime is ready.";

export const resolveChatComposerPromptInputRuntime = ({
  workspaceRepoPath,
  runtimeReadinessState,
  source,
}: ResolveChatComposerPromptInputRuntimeArgs): ChatComposerPromptInputRuntime => {
  if (source.kind === "session") {
    const runtimeKind = source.session.runtimeKind;
    if (!workspaceRepoPath) {
      return {
        state: "unavailable",
        runtimeKind,
        error: "Repository path is required to read selected session runtime data.",
      };
    }
    if (runtimeReadinessState !== "ready") {
      return {
        state: "waiting",
        runtimeKind,
        message: runtimeWaitingMessage,
      };
    }
    const session = source.session;

    return {
      state: "available",
      scope: "session",
      runtimeRef: toRuntimeWorkingDirectoryRef({
        repoPath: workspaceRepoPath,
        runtimeKind: session.runtimeKind,
        runtimeProfileId: source.runtimeProfileId ?? undefined,
        workingDirectory: session.workingDirectory,
        action: "read selected session runtime data",
      }),
    };
  }

  if (!workspaceRepoPath) {
    return {
      state: "unavailable",
      runtimeKind: null,
      error: "No repository selected.",
    };
  }
  if (!source.runtimeKind) {
    return {
      state: "unavailable",
      runtimeKind: null,
      error: "Select a runtime before using prompt input.",
    };
  }
  if (runtimeReadinessState !== "ready") {
    return {
      state: "waiting",
      runtimeKind: source.runtimeKind,
      message: runtimeWaitingMessage,
    };
  }
  return {
    state: "available",
    scope: "repo",
    runtimeRef: toRuntimeWorkingDirectoryRef({
      repoPath: workspaceRepoPath,
      runtimeKind: source.runtimeKind,
      runtimeProfileId: source.runtimeProfileId ?? undefined,
      workingDirectory: workspaceRepoPath,
      action: "read repo runtime data",
    }),
  };
};
