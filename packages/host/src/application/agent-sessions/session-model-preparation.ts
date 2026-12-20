import { withSavedRootScope } from "./session-saved-scope";
import { SUBAGENT_PROMPT } from "../subagents/subagent-prompt";
import type { createSessionCommandReadiness } from "./session-command-readiness";
import type {
  AgentSessionOperationPolicy,
  PreparedSessionModelUpdate,
} from "./agent-session-operation-policy";
import type {
  AgentSessionControlResumeInput,
  AgentSessionScope,
  AgentSessionLiveSnapshot,
  AgentSessionModelSelection,
  AgentSessionLiveRef,
  AgentSessionLiveEnvelope,
} from "@openducktor/contracts";
import { isInRunnerWorkspace } from "./runner-workspace-scope";
import { agentSessionRefKey } from "@openducktor/core";
import { Deferred, Effect, Exit } from "effect";
import { type HostError, HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { AgentSessionLiveStateService } from "./agent-session-live-state-service";
import type { createSessionOperationOwner } from "./session-operation-owner";
import type { createSessionTurnPreparation } from "./session-turn-preparation";
import { hasBlockingInput, isReadyForTurn } from "./session-foreground-readiness";

const readyForSettings = (session: AgentSessionLiveSnapshot): boolean =>
  session.canUpdateTurnSettings ? !hasBlockingInput(session) : isReadyForTurn(session);

/** Model stages run under the command owner's existing permit and lifetime. */
export const createSessionModelPreparation = ({
  owner,
  runtime,
  turnPreparation,
  policyFor,
  readAvailableSession,
  checkPending,
}: {
  policyFor: (scope: AgentSessionScope) => AgentSessionOperationPolicy;
  owner: ReturnType<typeof createSessionOperationOwner>;
  runtime: Pick<AgentSessionLiveStateService, "updateSessionModel" | "read">;
  turnPreparation: ReturnType<typeof createSessionTurnPreparation>;
} & Pick<
  ReturnType<typeof createSessionCommandReadiness>,
  "readAvailableSession" | "checkPending"
>) => {
  const waiters = new Map<
    string,
    { ref: AgentSessionLiveRef; waiter: Deferred.Deferred<void, HostError> }
  >();
  const waitUntilReady = (ref: AgentSessionLiveRef): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      const key = agentSessionRefKey(ref);
      const guarded = yield* owner.options();
      const assertCurrent = Effect.try({
        try: () => guarded.assertCurrent?.(),
        catch: (cause) =>
          new HostValidationError({
            field: "model",
            message: "Stop canceled the pending settings change.",
            cause,
          }),
      });
      yield* assertCurrent;
      const waiter = Deferred.makeUnsafe<void, HostError>();
      waiters.set(key, { ref, waiter });
      const { runnerId, workspaceId, runtimeKind, workingDirectory, externalSessionId } = ref;
      yield* runtime
        .read({ runnerId, workspaceId, runtimeKind, workingDirectory, externalSessionId })
        .pipe(
          Effect.flatMap((live) => {
            if (live.type !== "live")
              return new HostValidationError({
                field: "externalSessionId",
                message: "The session is not attached. Reopen it before changing its settings.",
              });
            if (live.session.statusUnavailableReason)
              return new HostOperationError({
                operation: "session.prepare-model",
                message: live.session.statusUnavailableReason,
              });
            return readyForSettings(live.session) ? Effect.void : Deferred.await(waiter);
          }),
          Effect.andThen(assertCurrent),
          Effect.ensuring(Effect.sync(() => waiters.delete(key))),
        );
    });
  const cancel = (ref: AgentSessionLiveRef): void => {
    const waiter = waiters.get(agentSessionRefKey(ref))?.waiter;
    if (waiter)
      Deferred.doneUnsafe(
        waiter,
        Exit.fail(
          new HostValidationError({
            field: "model",
            message:
              "Stop canceled the pending settings change. Select the settings again when the session is idle.",
          }),
        ),
      );
  };
  const observe = (change: AgentSessionLiveEnvelope): void => {
    if (change.type === "fault" && change.statusUnavailable && change.ref) {
      const waiter = waiters.get(agentSessionRefKey(change.ref))?.waiter;
      if (waiter)
        Deferred.doneUnsafe(
          waiter,
          Exit.fail(
            new HostOperationError({
              operation: "session.prepare-model",
              message: change.message,
            }),
          ),
        );
      return;
    }
    if (change.type === "snapshot") {
      const sessions = new Map(
        change.sessions.map((session) => [agentSessionRefKey(session.ref), session]),
      );
      for (const [key, pending] of waiters) {
        if (!isInRunnerWorkspace(pending.ref, change)) continue;
        const session = sessions.get(key);
        if (session) observe({ type: "session_upsert", session });
        else observe({ type: "session_removed", ref: pending.ref });
      }
      return;
    }
    if (change.type !== "session_upsert" && change.type !== "session_removed") return;
    const ref = change.type === "session_upsert" ? change.session.ref : change.ref;
    const waiter = waiters.get(agentSessionRefKey(ref))?.waiter;
    if (!waiter) return;
    if (change.type === "session_removed") {
      Deferred.doneUnsafe(
        waiter,
        Exit.fail(
          new HostValidationError({
            field: "externalSessionId",
            message: "The session stopped before its settings could change. Reopen it and retry.",
          }),
        ),
      );
    } else if (change.session.statusUnavailableReason) {
      Deferred.doneUnsafe(
        waiter,
        Exit.fail(
          new HostOperationError({
            operation: "session.prepare-model",
            message: change.session.statusUnavailableReason,
          }),
        ),
      );
    } else if (readyForSettings(change.session)) {
      Deferred.doneUnsafe(waiter, Exit.void);
    }
  };
  const continuationModel = (
    input: AgentSessionControlResumeInput,
    live: AgentSessionLiveSnapshot | undefined,
  ) =>
    Effect.gen(function* () {
      const root = yield* owner.root(input);
      const child = agentSessionRefKey(root) !== agentSessionRefKey(input);
      let selected: AgentSessionModelSelection | null = input.model
        ? { ...input.model, runtimeKind: input.runtimeKind }
        : null;
      if (child) {
        if (!live?.model)
          return yield* new HostValidationError({
            field: "model",
            message:
              "The selected child's current model is unknown. Reload its runtime state before continuing the interrupted turn.",
          });
        selected = { ...live.model, runtimeKind: live.model.runtimeKind ?? input.runtimeKind };
      }
      // Only prepareResume and the native child snapshot can supply this binding.
      return yield* turnPreparation.model(withSavedRootScope(input, root), selected, {
        kind: "continuation",
      });
    });

  const updateModel = (prepared: PreparedSessionModelUpdate) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const guarded = yield* owner.options("model");
        const workStartGuard = guarded.assertCurrent
          ? { assertCurrent: guarded.assertCurrent }
          : undefined;
        const selection = prepared.input.model
          ? { ...prepared.input.model, runtimeKind: prepared.input.runtimeKind }
          : null;
        yield* owner.modelChanged(selection, "unresolved");
        const native = yield* Effect.result(
          runtime.updateSessionModel({
            ...prepared.input,
            workStartGuard,
            onWorkIssued: guarded.onSent,
            onWorkAccepted: guarded.onAccepted,
          }),
        );
        if (native._tag === "Success") {
          guarded.onAccepted();
        }
        if (native._tag === "Failure" && !guarded.wasAccepted())
          return yield* Effect.fail(native.failure);
        const saved = yield* Effect.result(prepared.save);
        if (saved._tag === "Success") {
          yield* owner.modelChanged(selection, "committed");
          yield* saved.success;
          if (native._tag === "Failure") return yield* Effect.fail(native.failure);
          return;
        }
        const restored = yield* Effect.result(
          runtime.updateSessionModel(
            { ...prepared.input, model: prepared.previousModel, workStartGuard },
            "restore",
          ),
        );
        if (restored._tag === "Failure") {
          yield* owner.modelChanged(selection, "unresolved");
          return yield* new HostOperationError({
            operation: "agent-session.update-model",
            message: `${saved.failure.message} Runtime model restore failed: ${restored.failure.message}`,
            cause: { storeFailure: saved.failure, restoreFailure: restored.failure },
            details: {
              ref: prepared.input,
              storeFailure: saved.failure,
              restoreFailure: restored.failure,
            },
          });
        }
        yield* owner.modelChanged(
          prepared.previousModel
            ? { ...prepared.previousModel, runtimeKind: prepared.input.runtimeKind }
            : null,
          "restored",
        );
        return yield* Effect.fail(saved.failure);
      }),
    );

  type ModelUpdateInput = Parameters<typeof runtime.updateSessionModel>[0];
  const prepareUpdate = (input: ModelUpdateInput, policy: AgentSessionOperationPolicy) =>
    Effect.gen(function* () {
      yield* checkPending(input);
      const prepared = yield* policy.prepareModelUpdate(input);
      const root = yield* owner.root(input);
      if (root.sessionScope.subagent) {
        if (input.model?.profileId !== undefined)
          return yield* new HostValidationError({
            field: "model",
            message:
              "A subagent cannot use a native agent preset. Select a model without a preset.",
          });
        prepared.input = {
          ...withSavedRootScope(prepared.input, root),
          systemPrompt: SUBAGENT_PROMPT,
        };
      }
      const { model, runtimeKind } = input;
      if (model) {
        const previous = prepared.previousModel;
        yield* turnPreparation.model(
          prepared.input,
          { ...model, profileId: model.profileId ?? previous?.profileId, runtimeKind },
          { kind: "change", previous: previous ? { ...previous, runtimeKind } : null },
        );
      }
      return prepared;
    });

  return {
    continuationModel,
    observe,
    cancel,
    updateSessionModel: (input: ModelUpdateInput) =>
      Effect.gen(function* () {
        const policy = policyFor(input.sessionScope);
        const change = prepareUpdate(input, policy).pipe(Effect.flatMap(updateModel));
        yield* owner.run(
          input,
          "model",
          Effect.gen(function* () {
            yield* readAvailableSession(input);
            yield* waitUntilReady(input);
            yield* policy.run(input, "model", change);
          }),
          undefined,
          input.workStartGuard?.assertCurrent,
        );
      }),
  };
};
