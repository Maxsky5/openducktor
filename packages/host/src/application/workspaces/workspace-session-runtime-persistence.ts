import {
  type AcceptedAgentUserMessage,
  type AgentSessionControlResumeInput,
  type AgentSessionControlSummary,
  type AgentSessionControlUpdateTitleInput,
  type AgentSessionLiveRef,
  type AgentSessionScope,
  isAcceptedUserMessage,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { agentSessionRefKey, isSameSelection } from "@openducktor/core";
import { Effect, Exit, FiberSet, Scope } from "effect";
import {
  acceptedMessageInput,
  type AcceptedUserInput,
  buildWorkspaceSessionTitle,
  runtimeTitle,
} from "../../domain/workspace-sessions/workspace-session-title";
import {
  repositoryScopeForSession,
  resolveWorkspaceSessionSystemPrompt,
} from "../../domain/workspace-sessions/workspace-session-role";
import {
  createWorkspaceSessionNaming,
  type WorkspaceSessionNaming,
  type WorkspaceSessionNamingDependencies,
} from "./workspace-session-naming";
import { type HostError, HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { AgentSessionPersistencePort } from "../../ports/agent-session-persistence-port";
import { storeEffect } from "./workspace-session-store-effect";
import type {
  WorkspaceSessionStorePort,
  WorkspaceSessionStoreRef,
} from "../../ports/workspace-session-store-port";
import { findWorkspaceSessionOwner } from "./workspace-session-runtime-owners";
import type { WorkspaceSettingsService } from "./workspace-settings-model";
import type {
  AgentSessionOperationPolicy,
  AgentSessionSendContent,
  ScopedAgentSessionRef,
} from "../agent-sessions/agent-session-operation-policy";
import type { createWorkspaceSessionOperationGate } from "./workspace-session-operation-gate";
import {
  planNativeRename,
  syncTitleAfterTurn,
  type TitleSyncState,
  syncsTitleAfterTurn,
  titleSyncMode,
} from "./workspace-session-runtime-title-sync";
import {
  validateWorkspaceSessionTarget,
  type WorkspaceSessionTargetDependencies,
} from "./workspace-session-target";
import type {
  WorkspaceSessionRenameFailureReporter,
  WorkspaceSessionRuntimeTitleUpdater,
  WorkspaceSessionUpdatedPublisher,
} from "./workspace-session-persistence-callbacks";

type AcceptedMessagePlan = {
  input: Parameters<WorkspaceSessionStorePort["recordAcceptedMessage"]>[0];
  runtimeRename: AgentSessionControlUpdateTitleInput | null;
};

export const createWorkspaceSessionRuntimePersistence = ({
  store,
  settings,
  git,
  publishUpdated,
  operationGate,
  sessionTitleGate,
  updateRuntimeSessionTitle,
  reportRenameFailure,
  naming,
}: {
  store: WorkspaceSessionStorePort;
  settings: Pick<WorkspaceSettingsService, "getWorkspaceCatalog">;
  git: WorkspaceSessionTargetDependencies["git"];
  publishUpdated: WorkspaceSessionUpdatedPublisher;
  operationGate: ReturnType<typeof createWorkspaceSessionOperationGate>;
  sessionTitleGate: ReturnType<typeof createWorkspaceSessionOperationGate>;
  updateRuntimeSessionTitle: WorkspaceSessionRuntimeTitleUpdater;
  reportRenameFailure: WorkspaceSessionRenameFailureReporter;
  naming: WorkspaceSessionNamingDependencies;
}): AgentSessionPersistencePort &
  AgentSessionOperationPolicy & {
    recordActivity(ref: AgentSessionLiveRef, occurredAt: number): Effect.Effect<void, HostError>;
    isTitleSyncPending: (ref: AgentSessionLiveRef) => boolean;
    markTitleSyncPending: (ref: AgentSessionLiveRef) => void;
    /** Records a chat that this host created, so its first message can name it. */
    registerCreated: WorkspaceSessionNaming["registerCreated"];
    /** Stops background renames and title syncs before their runtime and store close. */
    shutdown: () => Effect.Effect<void>;
  } => {
  // Owns background renames and title syncs. Closing the scope interrupts them and waits.
  const jobsScope = Scope.makeUnsafe();
  const jobs = Effect.runSync(Scope.provide(FiberSet.make<void>(), jobsScope));
  const startJob = (job: Effect.Effect<void>) => FiberSet.run(jobs, job).pipe(Effect.asVoid);
  const sendsInFlight = new Set<string>();
  const titleSync: TitleSyncState = new Map();
  /** Saves locally and leaves the native title write until a completed turn. */
  const saveMessage = (
    runtimeRef: AgentSessionLiveRef,
    known: { ref: WorkspaceSessionStoreRef; session: WorkspaceSession },
    input: AcceptedMessagePlan["input"],
  ) =>
    Effect.gen(function* () {
      const saved = yield* storeEffect(store.recordAcceptedMessage(input));
      if (known.session.generatedTitle === null) {
        const key = agentSessionRefKey(runtimeRef);
        const state = titleSync.get(key);
        const titleAdded = runtimeTitle(known.session) === null && input.generatedTitle !== null;
        if (state === undefined || (state !== "pending" && titleAdded))
          titleSync.set(key, "pending");
      }
      yield* publishUpdated(known.ref.workspaceId, saved);
    });
  const find = (runtimeRef: ScopedAgentSessionRef) =>
    findWorkspaceSessionOwner({ store, settings }, runtimeRef);
  const requireActive = (session: WorkspaceSession) =>
    session.archivedAt === null
      ? Effect.void
      : Effect.fail(
          new HostValidationError({
            message: "Restore this Workspace Session before opening or changing it.",
            field: "sessionId",
          }),
        );
  const findActive = (runtimeRef: ScopedAgentSessionRef) =>
    Effect.gen(function* () {
      const known = yield* find(runtimeRef);
      if (!known) return null;
      yield* requireActive(known.session);
      yield* validateWorkspaceSessionTarget(
        { git },
        runtimeRef.repoPath,
        known.session.executionTarget,
      );
      return known;
    });
  /** Only a saved role grants a built-in role scope. A client value never does. */
  const savedScope = (scope: AgentSessionScope, known: { session: WorkspaceSession } | null) =>
    scope.kind !== "repository"
      ? scope
      : repositoryScopeForSession(
          scope.workspaceId,
          known?.session.roleSnapshot?.id,
          (known && runtimeTitle(known.session)) ?? scope.title,
        );
  const prepare = <Input extends AgentSessionControlResumeInput | AgentSessionSendContent>(
    input: Input,
  ) =>
    Effect.gen(function* () {
      const { sessionScope } = input;
      if (sessionScope.kind !== "repository") return { input, known: null };
      const known = yield* findActive(input);
      const scope = savedScope(sessionScope, known);
      if (!known) return { input: { ...input, sessionScope: scope }, known };
      const prepared = {
        ...input,
        sessionScope: scope,
        systemPrompt: resolveWorkspaceSessionSystemPrompt(known.session.roleSnapshot),
      };
      return {
        input:
          "resumeMode" in input
            ? { ...prepared, model: known.session.selectedModel ?? undefined }
            : prepared,
        known,
      };
    });
  const planAcceptedMessage = (
    known: { ref: WorkspaceSessionStoreRef; session: WorkspaceSession },
    runtimeRef: AgentSessionLiveRef,
    accepted: AcceptedUserInput,
  ): Effect.Effect<AcceptedMessagePlan, HostError> =>
    Effect.sync(() => {
      const input: Parameters<WorkspaceSessionStorePort["recordAcceptedMessage"]>[0] = {
        ...known.ref,
        generatedTitle: buildWorkspaceSessionTitle(accepted),
        occurredAt: accepted.occurredAt,
      };
      // Only a runtime that takes a title at once renames on an accepted message.
      if (titleSyncMode(runtimeRef.runtimeKind) !== "immediate")
        return { input, runtimeRename: null };
      const storedGeneratedTitle = known.session.generatedTitle ?? input.generatedTitle;
      const nextTitle = runtimeTitle({
        ...known.session,
        generatedTitle: storedGeneratedTitle,
      });
      const plannedRename = planNativeRename(known.session, nextTitle);
      const runtimeRename =
        plannedRename === null
          ? null
          : {
              ...plannedRename,
              repoPath: known.ref.repoPath,
              runtimeKind: known.session.runtimeKind,
              workingDirectory: known.session.executionTarget.workingDirectory,
            };
      return { input, runtimeRename };
    });
  const renameRuntimeTitle = (
    input: AgentSessionControlUpdateTitleInput,
  ): Effect.Effect<void, HostError> =>
    updateRuntimeSessionTitle(input).pipe(
      Effect.flatMap((result) =>
        result.status === "renamed"
          ? Effect.void
          : Effect.fail(
              new HostOperationError({
                operation: "workspaceSession.accepted-message.rename",
                message:
                  "The runtime session is not attached. The title stays on its prior value. Rename the session or send a message to sync the titles.",
              }),
            ),
      ),
    );
  const applyAcceptedMessage = (
    known: { ref: WorkspaceSessionStoreRef; session: WorkspaceSession },
    plan: AcceptedMessagePlan,
    runtimeRef: AgentSessionLiveRef,
  ) =>
    // After the native rename returns, shutdown waits for the save instead of stopping it.
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const { input, runtimeRename } = plan;
        if (syncsTitleAfterTurn(runtimeRef.runtimeKind))
          return yield* restore(saveMessage(runtimeRef, known, input));
        // Rename before saving so a failed native rename leaves the saved title alone.
        if (runtimeRename !== null) {
          const renamed = yield* Effect.result(restore(renameRuntimeTitle(runtimeRename)));
          if (renamed._tag === "Failure") {
            const recorded = yield* Effect.result(
              storeEffect(store.recordAcceptedMessage({ ...input, generatedTitle: null })),
            );
            if (recorded._tag === "Failure") {
              return yield* Effect.fail(
                new HostOperationError({
                  operation: "workspaceSession.accepted-message.persist",
                  message: `${renamed.failure.message} Saving the accepted message also failed: ${recorded.failure.message}`,
                  cause: { runtimeFailure: renamed.failure, storeFailure: recorded.failure },
                }),
              );
            }
            yield* publishUpdated(known.ref.workspaceId, recorded.success);
            return yield* Effect.fail(renamed.failure);
          }
        }
        const saved = yield* Effect.result(storeEffect(store.recordAcceptedMessage(input)));
        if (saved._tag === "Failure") {
          if (runtimeRename === null) return yield* Effect.fail(saved.failure);
          return yield* Effect.fail(
            new HostOperationError({
              operation: "workspaceSession.accepted-message.persist",
              message: `${saved.failure.message} The runtime session keeps the generated title and the Workspace Session has no saved title. Rename the session or send a message to sync the titles.`,
              cause: { storeFailure: saved.failure },
            }),
          );
        }
        yield* publishUpdated(known.ref.workspaceId, saved.success);
      }),
    );
  const chatNaming = createWorkspaceSessionNaming({
    naming,
    store,
    find,
    publishUpdated,
    reportRenameFailure,
    sessionTitleGate,
    titleSync,
    renameRuntimeTitle,
    storeEffect,
  });
  const recordAcceptedInput = (runtimeRef: ScopedAgentSessionRef, accepted: AcceptedUserInput) =>
    Effect.gen(function* () {
      const located = yield* find(runtimeRef);
      if (!located) return;
      const firstMessageNaming = chatNaming.takeFirstMessageNaming(runtimeRef, located, accepted);
      yield* sessionTitleGate.run(
        located.ref,
        Effect.gen(function* () {
          const known = yield* find(runtimeRef);
          if (!known) return;
          yield* applyAcceptedMessage(
            known,
            yield* planAcceptedMessage(known, runtimeRef, accepted),
            runtimeRef,
          );
        }),
      );
      // After the shortened title, so a runtime that syncs after the turn waits for it.
      if (firstMessageNaming) yield* startJob(firstMessageNaming);
    });
  const recordAcceptedMessage = (
    runtimeRef: ScopedAgentSessionRef,
    message: AcceptedAgentUserMessage,
  ) => recordAcceptedInput(runtimeRef, acceptedMessageInput(message));
  const recordObservedMessage = (
    runtimeRef: AgentSessionLiveRef,
    message: AcceptedAgentUserMessage,
  ) =>
    Effect.gen(function* () {
      const known = yield* find(runtimeRef);
      if (!known) return;
      const plan = yield* planAcceptedMessage(known, runtimeRef, acceptedMessageInput(message));
      if (syncsTitleAfterTurn(runtimeRef.runtimeKind))
        return yield* saveMessage(runtimeRef, known, plan.input);
      // Defer observed renames because a manual rename can hold the gate during live publication.
      const renamePending = plan.runtimeRename !== null || sessionTitleGate.isActive(known.ref);
      const saved = yield* storeEffect(
        store.recordAcceptedMessage(
          renamePending ? { ...plan.input, generatedTitle: null } : plan.input,
        ),
      );
      const published = yield* Effect.result(publishUpdated(known.ref.workspaceId, saved));
      // Start the saved title's rename before a publication failure can stop it.
      if (renamePending && !sendsInFlight.has(agentSessionRefKey(runtimeRef)))
        yield* startJob(
          recordAcceptedMessage(runtimeRef, message).pipe(
            Effect.catch((failure) => reportRenameFailure(runtimeRef, failure.message)),
          ),
        );
      if (published._tag === "Failure") return yield* Effect.fail(published.failure);
    });
  const recordActivity = (runtimeRef: AgentSessionLiveRef, occurredAt: number) =>
    Effect.gen(function* () {
      const known = yield* find(runtimeRef);
      if (!known || occurredAt <= (known.session.lastActivityAt ?? known.session.createdAt)) return;
      const saved = yield* storeEffect(
        store.recordActivity({ ...known.ref, activity: { type: "session_activity", occurredAt } }),
      );
      yield* publishUpdated(known.ref.workspaceId, saved);
    });
  const validateRef = (runtimeRef: ScopedAgentSessionRef) =>
    findActive(runtimeRef).pipe(Effect.asVoid);
  const runOperation = <A, E, R>(
    runtimeRef: ScopedAgentSessionRef,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | HostError, R> =>
    Effect.gen(function* () {
      const known = yield* find(runtimeRef);
      return yield* known ? operationGate.run(known.ref, effect) : effect;
    });
  return {
    shutdown: () => Scope.close(jobsScope, Exit.void),
    recordActivity,
    markTitleSyncPending: (ref) => {
      titleSync.set(agentSessionRefKey(ref), "pending");
    },
    isTitleSyncPending: (ref) => {
      const state = titleSync.get(agentSessionRefKey(ref));
      return state === "pending" || state === "queued";
    },
    run: (runtimeRef, operation, effect) => {
      if (operation !== "resume session" || runtimeRef.runtimeKind !== "codex")
        return runOperation(runtimeRef, effect);
      return Effect.suspend(() => {
        const key = agentSessionRefKey(runtimeRef);
        const previous = titleSync.get(key);
        return runOperation(runtimeRef, effect).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit)
              ? Effect.sync(() => {
                  if (titleSync.get(key) !== "pending") return;
                  if (previous === undefined) titleSync.delete(key);
                  else titleSync.set(key, previous);
                })
              : Effect.void,
          ),
        );
      });
    },
    runSend: (runtimeRef, effect) =>
      runOperation(
        runtimeRef,
        Effect.sync(() => {
          // Do not rename from an observation while a send still runs.
          sendsInFlight.add(agentSessionRefKey(runtimeRef));
        }).pipe(
          Effect.andThen(effect),
          Effect.ensuring(
            Effect.sync(() => {
              sendsInFlight.delete(agentSessionRefKey(runtimeRef));
            }),
          ),
        ),
      ),
    prepareResume: (input) =>
      Effect.gen(function* () {
        const { input: prepared, known } = yield* prepare(input);
        if (
          prepared.runtimeKind === "codex" &&
          prepared.sessionScope.kind === "repository" &&
          prepared.resumeMode !== "continue_interrupted_turn" &&
          titleSync.get(agentSessionRefKey(prepared)) !== "queued"
        )
          titleSync.set(agentSessionRefKey(prepared), "pending");
        return {
          input: prepared,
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
              if (prepared.runtimeKind === "codex" && summary.firstTurnCompleted === true)
                titleSync.set(agentSessionRefKey(prepared), "handled");
            }),
        };
      }),
    prepareForkSource: (input) =>
      Effect.gen(function* () {
        const known = yield* findActive(input);
        if (!known)
          return yield* new HostValidationError({
            field: "externalSessionId",
            message: "The fork source has no saved Workspace Session. Import it before forking.",
          });
        return {
          model: known.session.selectedModel,
          systemPrompt: resolveWorkspaceSessionSystemPrompt(known.session.roleSnapshot),
        };
      }),
    prepareSend: (input) => prepare(input).pipe(Effect.map((prepared) => prepared.input)),
    prepareDelivery: chatNaming.prepareDelivery,
    registerCreated: chatNaming.registerCreated,
    validateRef,
    prepareModelUpdate: (request) =>
      Effect.gen(function* () {
        const known = yield* findActive(request);
        const input = { ...request, sessionScope: savedScope(request.sessionScope, known) };
        if (!known) return { input, previousModel: null, save: Effect.succeed(Effect.void) };
        if (input.model === null)
          return yield* Effect.fail(
            new HostValidationError({
              message: "Select a Model for this Workspace Session.",
              field: "model",
            }),
          );
        const model = input.model;
        const selectedModel: NonNullable<WorkspaceSession["selectedModel"]> = {
          ...model,
          runtimeKind: input.runtimeKind,
          profileId: model.profileId ?? known.session.selectedModel?.profileId,
        };
        const profileId = known.session.runtimeProfileId;
        if (profileId !== undefined) selectedModel.runtimeProfileId = profileId;
        return {
          // A runtime that attaches a cold session needs the current role prompt.
          input: {
            ...input,
            systemPrompt: resolveWorkspaceSessionSystemPrompt(known.session.roleSnapshot),
          },
          previousModel: known.session.selectedModel,
          save: Effect.suspend(() =>
            storeEffect(store.setSelectedModel({ ...known.ref, selectedModel })),
          ).pipe(Effect.map((saved) => publishUpdated(known.ref.workspaceId, saved))),
        };
      }),
    recordAcceptedMessage,
    recordAcceptedGoal: recordAcceptedInput,
    observe: (envelope, provenance) =>
      Effect.gen(function* () {
        if (provenance === "baseline") return;
        if (envelope.type === "session_removed") {
          const key = agentSessionRefKey(envelope.ref);
          titleSync.delete(key);
          return;
        }
        if (envelope.type !== "transcript_event") return;
        const { event } = envelope;
        if (isAcceptedUserMessage(event)) {
          yield* recordObservedMessage(event.sessionRef, event);
        } else if (
          (event.type === "session_idle" || event.type === "session_turn_finished") &&
          event.turnOutcome !== undefined &&
          syncsTitleAfterTurn(event.sessionRef.runtimeKind)
        ) {
          yield* syncTitleAfterTurn(event.sessionRef, {
            state: titleSync,
            find,
            findActive,
            gate: sessionTitleGate,
            updateTitle: updateRuntimeSessionTitle,
            reportFailure: reportRenameFailure,
            startJob,
          });
        }
      }),
  };
};
