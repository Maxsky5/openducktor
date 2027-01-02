import {
  type AgentSessionControlSummary,
  isUnusedWorkspaceSession,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { isSameSelection } from "@openducktor/core";
import { Effect } from "effect";
import type {
  WorkspaceSessionStorePort,
  WorkspaceSessionStoreRef,
} from "../../ports/workspace-session-store-port";
import type { SessionMcpService } from "../agent-assets/session-mcp-service";
import type { WorkspaceSessionUpdatedPublisher } from "./workspace-session-persistence-callbacks";
import { storeEffect } from "./workspace-session-store-effect";

export const buildPreparedWorkspaceResume = <
  Prepared extends {
    workspaceId: string;
    runtimeKind: WorkspaceSession["runtimeKind"];
    workingDirectory: string;
    externalSessionId: string;
    sessionScope: { kind: string };
    resumeMode?: string | undefined;
  },
>({
  prepared,
  known,
  sessionMcp,
  store,
  publishUpdated,
  markCodexTitlePending,
  markCodexTitleHandled,
}: {
  prepared: Prepared;
  known: { readonly ref: WorkspaceSessionStoreRef; readonly session: WorkspaceSession } | null;
  sessionMcp: Pick<SessionMcpService, "resolveLenient">;
  store: WorkspaceSessionStorePort;
  publishUpdated: WorkspaceSessionUpdatedPublisher;
  markCodexTitlePending: () => void;
  markCodexTitleHandled: () => void;
}) =>
  Effect.gen(function* () {
    const resolvedMcp = known?.session.mcpServerOverrides
      ? yield* sessionMcp.resolveLenient({
          workspaceId: known.ref.workspaceId,
          runtimeKind: known.session.runtimeKind,
          runtimeProfileId: known.session.runtimeProfileId,
          sessionDirectory: known.session.executionTarget.workingDirectory,
          overrides: known.session.mcpServerOverrides,
        })
      : null;
    const savePrunedMcpOverrides =
      known && resolvedMcp?.changed
        ? () =>
            storeEffect(
              store.setMcpServerOverrides({
                ...known.ref,
                mcpServerOverrides: resolvedMcp.prunedOverrides ?? null,
              }),
            ).pipe(Effect.flatMap((saved) => publishUpdated(known.ref.workspaceId, saved)))
        : undefined;

    if (
      prepared.runtimeKind === "codex" &&
      prepared.sessionScope.kind === "repository" &&
      prepared.resumeMode !== "continue_interrupted_turn"
    ) {
      markCodexTitlePending();
    }

    const baseResult = {
      input: {
        ...prepared,
        mcpPlan: resolvedMcp?.plan,
        preLaunchMcpNotices: resolvedMcp?.notices,
        ...(known && isUnusedWorkspaceSession(known.session) && { hasNoMessages: true as const }),
      },
      save: (summary: AgentSessionControlSummary) =>
        Effect.gen(function* () {
          if (known && summary.model) {
            const selectedModel = { ...summary.model, runtimeKind: summary.runtimeKind };
            const profileId = selectedModel.runtimeProfileId ?? known.session.runtimeProfileId;
            if (profileId !== undefined) selectedModel.runtimeProfileId = profileId;
            if (!isSameSelection(known.session.selectedModel, selectedModel)) {
              const saved = yield* storeEffect(
                store.setSelectedModel({ ...known.ref, selectedModel }),
              );
              yield* publishUpdated(known.ref.workspaceId, saved);
            }
          }
          if (savePrunedMcpOverrides) yield* savePrunedMcpOverrides();
          if (summary.firstTurnCompleted === true && prepared.runtimeKind === "codex") {
            markCodexTitleHandled();
          }
        }),
    };
    return savePrunedMcpOverrides
      ? { ...baseResult, saveContinued: savePrunedMcpOverrides }
      : baseResult;
  });
