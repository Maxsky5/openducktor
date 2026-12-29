import {
  type AgentSessionAuthorizedRoot,
  type AgentSessionControlSummary,
  type AgentSessionLiveRef,
  type RuntimeProfileId,
  RUNTIME_HOST_TRAITS_BY_KIND,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  type ReadModelPreferences,
  requireEnabledModel,
} from "../runtimes/runtime-model-selection";
import type { HostError } from "../../effect/host-errors";
import type {
  AgentSessionLiveAdapterRegistryPort,
  AgentSessionRuntimeAdapterPort,
} from "../../ports/agent-session-live-adapter-port";
import { messageAcceptedFailure } from "../../ports/agent-session-send-error";
import type { createAgentSessionLiveRuntimeLifecycle } from "./agent-session-live-runtime-lifecycle";
import type { createRuntimeSessionEngagement } from "./agent-session-runtime-engagement";
import type { AgentSessionLiveStateService } from "./agent-session-live-state-service.types";
import { allowRuntimeDeniedAction } from "./live-denied-action";
import { createLiveContinuation } from "./live-session-continuation";
import type { createLaunchMcpNoticeWrapper } from "./live-observation-publications";
import type { createLiveSessionStartAdmission } from "./live-session-start-admission";
import type { createLiveWorkflowObservations } from "./live-workflow-observations";
import type { createStartedSessionRoots } from "./started-session-roots";

import type { LiveSessionProfileResolutionInput } from "./live-session-profile-resolver";

export type LiveSessionControlRunner = <A>(
  scope: LiveSessionProfileResolutionInput,
  control: (adapter: AgentSessionRuntimeAdapterPort) => Effect.Effect<A, HostError>,
  isCommitted?: (result: A) => boolean,
) => Effect.Effect<A, HostError>;

export type ResolvedLiveSessionControlRunner = <A>(
  scope: Pick<AgentSessionLiveRef, "runnerId" | "workspaceId" | "runtimeKind">,
  runtimeProfileId: RuntimeProfileId,
  control: (adapter: AgentSessionRuntimeAdapterPort) => Effect.Effect<A, HostError>,
  isCommitted?: (result: A) => boolean,
) => Effect.Effect<A, HostError>;

export type LiveSessionControlOperations = Pick<
  AgentSessionLiveStateService,
  | "replyApproval"
  | "allowDeniedAction"
  | "replyQuestion"
  | "startSession"
  | "resumeSession"
  | "continueInterruptedTurn"
  | "forkSession"
  | "sideChatFork"
  | "sendUserMessage"
  | "controlGoal"
  | "updateSessionModel"
  | "updateSessionTitle"
  | "stopSession"
  | "stopBackgroundTask"
  | "releaseSession"
>;

const identifyStartedRoot =
  (
    roots: ReturnType<typeof createStartedSessionRoots>,
    { workspaceId, sideChat }: Pick<AgentSessionAuthorizedRoot, "workspaceId" | "sideChat">,
  ) =>
  (summary: AgentSessionControlSummary) =>
    roots.identifyStart({ ...summary, workspaceId }, sideChat);

export const createLiveSessionControlOperations = ({
  readModelPreferences,
  adapterRegistry,
  engagement,
  lifecycle,
  observations,
  clearComposerPrediction,
  startedRoots,
  withStartAdmission,
  wrapMcpLaunch,
  runControl,
  runResolvedControl,
  runAdmittedControl,
  releaseWorkflowLaunchHold,
}: {
  readModelPreferences: ReadModelPreferences;
  adapterRegistry: AgentSessionLiveAdapterRegistryPort;
  engagement: ReturnType<typeof createRuntimeSessionEngagement>;
  lifecycle: ReturnType<typeof createAgentSessionLiveRuntimeLifecycle>;
  observations: ReturnType<typeof createLiveWorkflowObservations>;
  /** A stop, a fork, or a release ends the prediction of the last turn. The stream sees new turns. */
  clearComposerPrediction: (ref: AgentSessionLiveRef) => Effect.Effect<void>;
  startedRoots: ReturnType<typeof createStartedSessionRoots>;
  withStartAdmission: ReturnType<typeof createLiveSessionStartAdmission>;
  wrapMcpLaunch: ReturnType<typeof createLaunchMcpNoticeWrapper>;
  runControl: LiveSessionControlRunner;
  runResolvedControl: ResolvedLiveSessionControlRunner;
  runAdmittedControl: LiveSessionControlRunner;
  releaseWorkflowLaunchHold: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
}): LiveSessionControlOperations => ({
  replyApproval: (input, options) =>
    withStartAdmission(
      (
        input: Parameters<AgentSessionLiveStateService["replyApproval"]>[0],
        runtimeProfileId: RuntimeProfileId,
      ) =>
        adapterRegistry
          .resolveForScope({ ...input, runtimeProfileId })
          .pipe(
            Effect.flatMap((adapter) =>
              engagement.trackReplies(adapter).replyApproval(input, options),
            ),
          ),
    )(input),
  // Allow can start a turn, so it uses the start admission of a message send.
  allowDeniedAction: withStartAdmission((input, runtimeProfileId) =>
    runResolvedControl(input, runtimeProfileId, (adapter) =>
      allowRuntimeDeniedAction(adapter, input),
    ),
  ),
  replyQuestion: withStartAdmission((input, runtimeProfileId) =>
    adapterRegistry
      .resolveForScope({ ...input, runtimeProfileId })
      .pipe(Effect.flatMap((adapter) => engagement.trackReplies(adapter).replyQuestion(input))),
  ),
  startSession: wrapMcpLaunch((input, runtimeProfileId) =>
    runResolvedControl(input, runtimeProfileId, (adapter) =>
      readModelPreferences(input.runtimeKind, adapter.binding.runtimeProfileId).pipe(
        Effect.flatMap((profile) => requireEnabledModel(input.runtimeKind, profile, input.model)),
        Effect.andThen(() =>
          adapter.startSession(input).pipe(Effect.tap(identifyStartedRoot(startedRoots, input))),
        ),
      ),
    ),
  ),
  resumeSession: wrapMcpLaunch((input, runtimeProfileId) =>
    runResolvedControl(input, runtimeProfileId, (adapter) => adapter.resumeSession(input)),
  ),
  continueInterruptedTurn: wrapMcpLaunch(
    createLiveContinuation(adapterRegistry, engagement, lifecycle.requireAttached),
  ),
  sideChatFork: (input) => runControl(input, (adapter) => adapter.sideChatFork(input)),
  forkSession: wrapMcpLaunch((input, runtimeProfileId) =>
    clearComposerPrediction({
      ...input,
      externalSessionId: input.parentExternalSessionId,
      workingDirectory: input.sourceWorkingDirectory ?? input.workingDirectory,
    }).pipe(
      Effect.andThen(
        runResolvedControl(input, runtimeProfileId, (adapter) =>
          readModelPreferences(input.runtimeKind, adapter.binding.runtimeProfileId).pipe(
            Effect.flatMap((profile) =>
              requireEnabledModel(input.runtimeKind, profile, input.model),
            ),
            Effect.andThen(() =>
              adapter.forkSession(input).pipe(Effect.tap(identifyStartedRoot(startedRoots, input))),
            ),
          ),
        ),
      ),
    ),
  ),
  sendUserMessage: (input, options) =>
    withStartAdmission(
      (
        input: Parameters<AgentSessionLiveStateService["sendUserMessage"]>[0],
        runtimeProfileId: RuntimeProfileId,
      ) =>
        Effect.gen(function* () {
          const adapter = engagement.trackControls(
            yield* adapterRegistry.resolveControlForScope({ ...input, runtimeProfileId }),
          );
          // A handoff continues a named chat. Its first native prompt can contain private history.
          if (input.handoff) startedRoots.excludeHandoff(input);
          const acceptedMessage = yield* adapter.sendUserMessage(input, options);
          observations.clearLaunchFailure(input);
          yield* lifecycle
            .requireAttached(adapter.binding)
            .pipe(Effect.mapError(messageAcceptedFailure(input, acceptedMessage, "live_update")));
          return acceptedMessage;
        }),
    )(input),
  controlGoal: (input, options) =>
    withStartAdmission(
      (
        input: Parameters<AgentSessionLiveStateService["controlGoal"]>[0],
        runtimeProfileId: RuntimeProfileId,
      ) =>
        runResolvedControl(input, runtimeProfileId, (adapter) =>
          adapter.controlGoal(input, options),
        ),
    )(input),
  updateSessionModel: (input, mode) =>
    runAdmittedControl(input, (adapter) =>
      readModelPreferences(input.runtimeKind, adapter.binding.runtimeProfileId).pipe(
        Effect.flatMap((profile) =>
          mode === "restore"
            ? Effect.void
            : requireEnabledModel(input.runtimeKind, profile, input.model),
        ),
        Effect.andThen(() => adapter.updateSessionModel(input)),
      ),
    ),
  updateSessionTitle: (input) =>
    runAdmittedControl(
      input,
      (adapter) => adapter.updateSessionTitle(input),
      (outcome) => outcome.status === "renamed",
    ),
  stopSession: (input) =>
    runControl(input, (adapter) => adapter.stopSession(input)).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          if (RUNTIME_HOST_TRAITS_BY_KIND[input.runtimeKind].stopReleasesSession)
            startedRoots.releaseSession(input);
        }),
      ),
      Effect.andThen(releaseWorkflowLaunchHold(input)),
      Effect.andThen(clearComposerPrediction(input)),
    ),
  stopBackgroundTask: (input) => runControl(input, (adapter) => adapter.stopBackgroundTask(input)),
  releaseSession: (input) =>
    runControl(input, (adapter) => adapter.releaseSession(input)).pipe(
      Effect.andThen(releaseWorkflowLaunchHold(input)),
      Effect.andThen(clearComposerPrediction(input)),
      Effect.tap(() =>
        Effect.sync(() => {
          startedRoots.releaseSession(input);
          observations.clearMcpNotices(input);
        }),
      ),
    ),
});
