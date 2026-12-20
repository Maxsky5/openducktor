import { defaultRuntimeProfileId, type RunnerWorkspaceRef } from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Effect } from "effect";
import {
  createAgentSessionLiveStateService,
  type AgentSessionLiveStateService,
} from "../../../application/agent-sessions/agent-session-live-state-service";
import { createDeniedToolPartRecords } from "../../../application/agent-sessions/denied-tool-part-records";
import { createHostApprovalPolicy } from "../../../application/agent-sessions/host-approval-policy";
import { projectHandoffEnvelope } from "../../../application/agent-sessions/runtime-handoff-history";
import { createUsageLimitAutoResumeService } from "../../../application/agent-sessions/usage-limit-auto-resume-service";
import type { RuntimeDefinitionsService } from "../../../application/runtimes/runtime-definitions-service";
import { createRuntimeQueryAdapters } from "../../../application/runtimes/runtime-query-adapters";
import {
  toHostOperationError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import { createLiveSessionAdapterRegistry } from "../../../adapters/agent-sessions/live-session-adapter-registry";
import type { RuntimeAdmissionPort } from "../../../ports/runtime-admission-port";
import type { HostLifecycleLogger } from "../../host-lifecycle";
import { digestHandoffPrefix } from "../shared/handoff-prefix-digest";
import { createLiveSessionFaultLogger } from "../shared/node-host-lifecycle-logger";
import {
  createLiveSessionPublisher,
  createRuntimeImpactSignal,
} from "../shared/runtime-lifecycle-publisher";
import type { NodeRunnerLiveInputs } from "../../../adapters/runner-link/runner-side/server-live-inputs";

/**
 * The live sessions of the runner, with the work that they do without a client: the workflow
 * approval policy and the auto-resume after a usage limit. They read server data and report to
 * the server only through the server requests of `inputs`.
 */
export const createRunnerLiveState = ({
  inputs,
  readModelPreferences,
  runtimeAdmission,
  definitions,
  lifecycleLogger,
  onBackgroundFailure,
}: {
  inputs: NodeRunnerLiveInputs;
  readModelPreferences: import("../../../application/runtimes/runtime-model-selection").ReadModelPreferences;
  runtimeAdmission: RuntimeAdmissionPort;
  definitions: RuntimeDefinitionsService;
  lifecycleLogger: HostLifecycleLogger;
  onBackgroundFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void>;
}) => {
  const liveSessionAdapterRegistry = createLiveSessionAdapterRegistry();
  // Live changes reach the clients as host events of the runner.
  const hostEvents = { publish: inputs.publishHostEvent };
  const publishLive = createLiveSessionPublisher(hostEvents);
  const signalImpact = createRuntimeImpactSignal(hostEvents);
  const deniedToolParts = createDeniedToolPartRecords();
  const faultLog = createLiveSessionFaultLogger(lifecycleLogger);
  const resolveSessionProfileId = inputs.createSessionProfileIdResolver(
    () => agentSessionLiveStateService,
  );
  const agentSessionLiveStateService: AgentSessionLiveStateService =
    createAgentSessionLiveStateService({
      readModelPreferences,
      runtimeAdmission,
      // Only a user message that starts with the handoff intro waits for its server receipt.
      projectLiveEnvelope: (envelope) =>
        projectHandoffEnvelope(envelope, inputs.readHandoffReceipt, digestHandoffPrefix),
      resolveSessionProfileId,
      adapterRegistry: liveSessionAdapterRegistry,
      readSessionRootRefs: inputs.readSessionRootRefs,
      primeRolePolicies: inputs.primeRolePolicies,
      persistence: inputs.persistence,
      processStartAdmission: inputs.processStartAdmission,
      batchPublications: inputs.batchHostEvents,
      faultLog,
      publish: (envelope) => {
        deniedToolParts.observe(envelope);
        publishLive(envelope);
        signalImpact(envelope);
      },
      observeWorkflowInput: (envelope) => {
        autoResume.observe(envelope);
        approval.observe(envelope);
      },
      onRuntimeRegistered: (adapter) => autoResume.runtimeRegistered(adapter),
    });
  /** The saved roots of a workspace checkout, with the sessions that started here since. */
  const readRoots = (scope: RunnerWorkspaceRef) =>
    inputs.readSessionRootRefs(scope).pipe(
      Effect.map((saved) => {
        const keys = new Set(saved.map((root) => agentSessionRefKey(root)));
        const started = agentSessionLiveStateService.readStartedRoots(scope);
        return [...saved, ...started.filter((root) => !keys.has(agentSessionRefKey(root)))];
      }),
    );
  const approval = createHostApprovalPolicy({
    live: agentSessionLiveStateService,
    readRoots,
    definitions,
    readReadOnlyRejection: inputs.readReadOnlyRejection,
    resolveWorkflowRolePolicy: inputs.resolveWorkflowRolePolicy,
    reportFailure: (error) =>
      onBackgroundFailure(toHostOperationError(error, "approval-policy.observe")),
  });
  const autoResume = createUsageLimitAutoResumeService({
    live: agentSessionLiveStateService,
    resume: inputs.resumeSession,
    readRoots: inputs.readSessionRootRefs,
    listWorkspaceScopes: inputs.listOpenWorkspaceScopes,
    readEnabled: inputs.readAutoResumeEnabled,
    onBackgroundFailure,
    logReadFailure: faultLog,
    readUsageLimitRecovery: (ref) =>
      Effect.gen(function* () {
        const runtimeProfileId =
          (yield* resolveSessionProfileId(ref)) ?? defaultRuntimeProfileId(ref.runtimeKind);
        const adapter = yield* liveSessionAdapterRegistry.resolveForScope({
          ...ref,
          runtimeProfileId,
        });
        return yield* adapter.queries.readUsageLimitRecovery(ref);
      }),
  });
  const composerPredictions = {
    ...agentSessionLiveStateService.composerPredictions,
    initialize: () =>
      agentSessionLiveStateService.composerPredictions
        .initialize(inputs.readComposerPredictionsEnabled())
        .pipe(
          Effect.catch((cause) =>
            onBackgroundFailure(toHostOperationError(cause, "composer-predictions.read-setting")),
          ),
        ),
  };
  return {
    liveSessionAdapterRegistry,
    composerPredictions,
    live: agentSessionLiveStateService,
    resolveSessionProfileId,
    approval,
    autoResume,
    queryAdapters: createRuntimeQueryAdapters({
      adapterRegistry: liveSessionAdapterRegistry,
      deniedToolParts,
      resolveSessionProfileId,
    }),
  };
};
