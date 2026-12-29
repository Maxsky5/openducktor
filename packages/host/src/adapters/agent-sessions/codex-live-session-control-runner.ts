import type {
  AgentSessionControlSummary,
  AgentSessionLiveRef,
  AgentSessionAuthorizedRoot,
} from "@openducktor/contracts";
import type { AgentSessionSummary, AgentSessionTitleUpdateResult } from "@openducktor/core";
import { Effect } from "effect";
import {
  toAgentSessionControlSummary,
  toStartedSessionRoot,
} from "../../application/agent-sessions/agent-session-control-summary";
import { commitTitleUpdate } from "../../application/agent-sessions/agent-session-title-update";
import { type HostError, toHostOperationError } from "../../effect/host-errors";
import type { AgentSessionTitleUpdateOutcome } from "../../ports/agent-session-live-adapter-port";
import type { CodexSessionController } from "./codex-live-session-adapter-contract";

export const createCodexControlRunner = ({
  runtimeId,
  refreshProjection,
  reportProjectionFailure,
  controller,
}: {
  runtimeId: string;
  controller: Pick<CodexSessionController, "listLiveSessionSnapshots">;
  refreshProjection: (admittedRoot?: AgentSessionAuthorizedRoot) => Effect.Effect<void, HostError>;
  reportProjectionFailure: (
    ref: AgentSessionLiveRef,
    failure: HostError,
  ) => Effect.Effect<void, HostError>;
}) => ({
  runSummary: (
    operation: string,
    runnerId: string,
    run: () => Promise<AgentSessionSummary>,
    creation?: Pick<AgentSessionAuthorizedRoot, "runnerId" | "workspaceId" | "sessionScope">,
  ): Effect.Effect<AgentSessionControlSummary, HostError> =>
    Effect.tryPromise({
      try: run,
      catch: (cause) => toHostOperationError(cause, operation, { runtimeId }),
    }).pipe(
      Effect.tap((summary) =>
        refreshProjection(creation ? toStartedSessionRoot(creation, summary) : undefined),
      ),
      Effect.flatMap((summary) => {
        const model = controller
          .listLiveSessionSnapshots(runtimeId)
          .find(
            (snapshot) =>
              snapshot.ref.externalSessionId === summary.externalSessionId &&
              snapshot.ref.workingDirectory === summary.workingDirectory,
          )?.model;
        return toAgentSessionControlSummary(
          model ? { ...summary, model } : summary,
          runnerId,
          operation,
        );
      }),
    ),
  runTitleUpdate: (
    operation: string,
    ref: AgentSessionLiveRef,
    run: () => Promise<AgentSessionTitleUpdateResult>,
  ): Effect.Effect<AgentSessionTitleUpdateOutcome, HostError> =>
    Effect.tryPromise({
      try: run,
      catch: (cause) => toHostOperationError(cause, operation, { runtimeId }),
    }).pipe(
      Effect.flatMap((result) =>
        commitTitleUpdate(
          result,
          () => refreshProjection(),
          (failure) => reportProjectionFailure(ref, failure),
        ),
      ),
    ),
});
