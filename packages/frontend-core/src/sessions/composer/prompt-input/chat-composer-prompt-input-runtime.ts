import type { WorkspaceCheckoutRef } from "../../../workspaces/workspace-runner";
import type { RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import type { RuntimeReadinessState } from "../../../lib/runtime-readiness";
import type { RuntimeCatalogRef } from "../../../queries/runtime-catalog";
import {
  checkoutRuntimeRef,
  toRuntimeWorkingDirectoryRef,
} from "../../agent-orchestrator/support/session-runtime-ref";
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
  /** The checkout of the workspace. Null without a workspace. */
  checkout: WorkspaceCheckoutRef | null;
  /** False when the composer cannot read the working directory. */
  enabled?: boolean;
  runtimeReadinessState: RuntimeReadinessState;
  source: ChatComposerPromptInputRuntimeSource;
};

const runtimeWaitingMessage = "File search is unavailable until the runtime is ready.";

export const resolveChatComposerPromptInputRuntime = ({
  checkout,
  enabled = true,
  runtimeReadinessState,
  source,
}: ResolveChatComposerPromptInputRuntimeArgs): ChatComposerPromptInputRuntime => {
  if (!checkout) {
    return {
      state: "unavailable",
      runtimeKind: source.kind === "session" ? source.session.runtimeKind : null,
      error:
        source.kind === "session"
          ? "A workspace is required to read selected session runtime data."
          : "No repository selected.",
    };
  }
  const runtimeKind = source.kind === "session" ? source.session.runtimeKind : source.runtimeKind;
  if (!runtimeKind) {
    return {
      state: "unavailable",
      runtimeKind: null,
      error: "Select a runtime before using prompt input.",
    };
  }
  if (!enabled || runtimeReadinessState !== "ready") {
    return { state: "waiting", runtimeKind, message: runtimeWaitingMessage };
  }
  if (source.kind === "session") {
    const session = source.session;

    return {
      state: "available",
      scope: "session",
      runtimeRef: toRuntimeWorkingDirectoryRef({
        runnerId: session.runnerId,
        workspaceId: checkout.workspaceId,
        runtimeKind: session.runtimeKind,
        runtimeProfileId: source.runtimeProfileId ?? undefined,
        workingDirectory: session.workingDirectory,
        action: "read selected session runtime data",
      }),
    };
  }

  return {
    state: "available",
    scope: "repo",
    runtimeRef: checkoutRuntimeRef(checkout, {
      runtimeKind,
      runtimeProfileId: source.runtimeProfileId,
    }),
  };
};
