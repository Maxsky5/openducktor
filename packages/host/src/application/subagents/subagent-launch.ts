import {
  type AgentMessageTarget,
  type SessionLaunchResult,
  type SubagentStartInput,
  type SubagentStartReply,
  SESSION_WAIT_TIMEOUT_MS,
  SUBAGENT_RUNNING_NEXT,
} from "@openducktor/contracts";
import { agentSessionRefsEqual, subagentModelSelection } from "@openducktor/core";
import type { RunOnRunner } from "../../ports/runner-registry-port";
import { transferredProfile, type LaunchTransfer } from "../agent-sessions/transferred-launch";
import { Clock, Deferred, Effect } from "effect";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { type HostError, toHostOperationError } from "../../effect/host-errors";
import { createSerialGate } from "../../effect/serial-gate";
import type { SessionLaunchRuntimePort } from "../../ports/session-launch-runtime-port";
import type { SavedSubagent, SideChatStorePort } from "../../ports/side-chat-store-port";
import type { RuntimeAdmissionPort } from "../../ports/runtime-admission-port";
import type { AgentMessageDeliveryDependencies } from "../agent-sessions/agent-message-delivery-service";
import { sendOutcome } from "../agent-sessions/agent-message-send-outcome";
import type { AgentSessionLiveControlPort } from "../agent-sessions/agent-session-live-state-service";
import {
  childSessionOwner,
  isIdleChildSession,
  resolveChildOwnershipScope,
} from "../agent-sessions/child-session";
import type { RuntimeHandoffCommandDependencies } from "../agent-sessions/runtime-handoff-command-types";
import { runnerWorkspaceScopeOf } from "../agent-sessions/runner-workspace-scope";
import { createSessionLaunchService } from "../agent-sessions/session-launch-service";
import type { SessionLaunchContext } from "../agent-sessions/session-launch-types";
import { nativeMember } from "../agent-sessions/side-chat-context";
import type { RuntimeOwnershipScopeDependencies } from "../workspaces/workspace-session-import-owners";
import type { RequireSubagentEffort } from "./subagent-effort";
import type { SubagentHistory } from "./subagent-history";
import type { SubagentEvents } from "./subagent-events";
import type { SubagentParents } from "./subagent-parent";
import { promptPreview, fitsLaunchFailure, launchReply } from "./subagent-results";
import { SUBAGENT_PROMPT } from "./subagent-prompt";
import {
  type Conversation,
  type Delegation,
  type Run,
  type SubagentRuns,
  createDelegation,
  createRun,
  invalidSubagent,
  statusOf,
} from "./subagent-runs";

type LaunchReservation = {
  wait: Effect.Effect<{ runnerId: string; transfer: LaunchTransfer | undefined }, HostError>;
  release: Effect.Effect<void>;
};
export type ReserveSubagent = (runId: string) => Effect.Effect<LaunchReservation, HostError>;

type Request = {
  run: Run;
  prompt: string;
  uncertain?: boolean;
  admitted: Deferred.Deferred<void>;
  ownerCleanup: Deferred.Deferred<never, HostError>;
};
type Context = SessionLaunchContext<Request, SessionLaunchResult>;
export type SubagentLaunchDependencies = RuntimeOwnershipScopeDependencies &
  Pick<RuntimeHandoffCommandDependencies, "worktreeReads" | "policyFor"> & {
    live: Pick<AgentSessionLiveControlPort, "startSession">;
    runtime: SessionLaunchRuntimePort;
    admission: RuntimeAdmissionPort;
    parents: SubagentParents;
    runs: SubagentRuns;
    events: SubagentEvents;
    store: Pick<SideChatStorePort, "create" | "findLaunch">;
    restore: (saved: SavedSubagent) => Effect.Effect<Delegation, HostError>;
    inspect: SubagentHistory["get"];
    requireEffort: RequireSubagentEffort;
    onRunner: RunOnRunner;
    digest: (bytes: Uint8Array) => string;
    runBackground: AgentMessageDeliveryDependencies["runInBackground"];
    newId: () => string;
    stopped: (ref: AgentMessageTarget) => boolean;
  };

function createChild(deps: SubagentLaunchDependencies, ctx: Context) {
  return Effect.gen(function* () {
    const {
      view: { title, model, runId },
      session,
    } = ctx.request.run;
    const { id, parent } = session;
    const { target } = parent;
    const { workspaceId, runnerId, workingDirectory, sessionScope } = target;
    const { runtimeKind, runtimeProfileId } = model;
    const scope = runnerWorkspaceScopeOf(target);
    const ownershipScope = yield* resolveChildOwnershipScope(deps, scope, () =>
      invalidSubagent("Restore the parent checkout before delegating."),
    );
    yield* deps.parents.recheck(parent);
    yield* ctx.checkCanceled();
    if (session.stopping || session.stopped || deps.stopped(target))
      return yield* invalidSubagent("The parent stopped before the subagent could start.");
    const { delegation: binding, ...started } = yield* deps.live.startSession({
      ...scope,
      runtimeKind,
      runtimeProfileId,
      workingDirectory,
      sessionScope,
      model,
      systemPrompt: SUBAGENT_PROMPT,
      workStartGuard: { assertCurrent: ctx.assertCurrent },
      delegation: { subagentId: id, parent: { ...scope, ...nativeMember(target) } },
    });
    const member = { ...nativeMember(started), runtimeProfileId };
    const ref = { ...scope, ...member };
    if (agentSessionRefsEqual(ref, target))
      return yield* invalidSubagent(
        "The runtime returned the parent session. Select a runtime that can start a separate conversation.",
      );
    yield* ctx.createdSession(workspaceId, started, { hold: false });
    return yield* Effect.gen(function* () {
      if (!binding || !isIdleChildSession(started, { runnerId, runtimeKind, workingDirectory }))
        return yield* invalidSubagent(
          "The runtime did not create an idle session with the requested permissions, profile and checkout. Check the runner.",
        );
      const record = yield* deps.parents.recheck(parent);
      const saved = childSessionOwner({
        id,
        parent: parent.chat,
        record,
        member,
        model,
        startedAt: started.startedAt,
        now: yield* Clock.currentTimeMillis,
        subagentTitle: title,
      });
      yield* ctx.checkCanceled();
      const { clientRequestId, requestFingerprint } = session;
      yield* deps.store.create({
        ...saved,
        ownershipScope,
        subagent: {
          title,
          delegation: { firstRunId: runId, clientRequestId, requestFingerprint, binding },
        },
      });
      ctx.ownershipSaved();
      const childTarget = { ...ref, sessionScope };
      deps.runs.link(session, { chat: saved.child, target: childTarget });
      return childTarget;
    }).pipe(
      Effect.tapError(() =>
        ctx.stopSession(ref).pipe(
          Effect.catch(() =>
            Effect.sync(() => {
              // Settlement records the native error alongside the original launch failure.
              session.stopUnowned = () => deps.runtime.stopSession(ref);
            }),
          ),
        ),
      ),
    );
  });
}

export function createSubagentLauncher(deps: SubagentLaunchDependencies) {
  const { runtime, runs } = deps;
  const gate = createSerialGate();
  const launch = createSessionLaunchService<Request, SessionLaunchResult>({
    runtime,
    key: ({ run }) => run.session.id,
    initial: ({ run }) =>
      Effect.succeed({
        workspaceId: run.session.parent.chat.workspaceId,
        status: "completed",
        model: run.view.model,
      }),
    run: (ctx) =>
      Effect.gen(function* () {
        // No worker starts native work until Stop can see its cancellation handle.
        yield* Deferred.await(ctx.request.admitted);
        yield* ctx.checkCanceled();
        const { run, prompt } = ctx.request;
        const { parent } = run.session;
        const { target } = parent;
        const child = yield* deps.admission.admit(
          run.view.model.runtimeProfileId,
          deps
            .policyFor(target.sessionScope)
            .run(
              target,
              "start subagent",
              deps.worktreeReads.runWorktreeRead(
                target.workingDirectory,
                Effect.uninterruptible(createChild(deps, ctx)),
              ),
            ),
        );
        yield* deps.parents.recheck(parent);
        yield* ctx.send(undefined, (options) =>
          Effect.gen(function* () {
            const sent = yield* sendOutcome(
              runtime.sendUserMessage(
                {
                  ...child,
                  delivery: "new_turn",
                  submissionId: run.view.runId,
                  parts: [{ kind: "text", text: prompt }],
                  resolvedQuestionRequestIds: [],
                },
                options,
              ),
            );
            if (sent.kind === "accepted") return sent.acceptedMessage;
            if (sent.kind === "unknown") ctx.request.uncertain = true;
            return yield* sent.error;
          }),
        );
      }).pipe(
        // Archive holds the family gates. Do not wait on a gate it cannot release until we settle.
        Effect.raceFirst(Deferred.await(ctx.request.ownerCleanup)),
      ),
  });
  const settle = (request: Request, result: SessionLaunchResult) => {
    const { run } = request;
    const { session } = run;
    delete session.launch;
    if (session.stopping || session.stopped || run.outcome) return;
    if (result.acceptedMessage?.type === "user_message" && session.child) {
      deps.events.receipt(session.child.target, result.acceptedMessage);
    } else if (request.uncertain) {
      runs.uncertain(run);
    } else if (result.status === "canceled") {
      runs.finish(run, { status: "cancelled" });
    } else if (run.view.status === "starting") {
      const reason = result.failure
        ? [result.failure.message, ...result.failure.cleanupErrors].join(" ")
        : "The runtime did not accept the first prompt.";
      runs.finish(run, {
        status: "failed",
        problem: {
          reason,
          correction: "Check the selected runtime and model, then start a new run.",
        },
      });
    }
  };
  const failStart = (run: Run, failure: HostError) =>
    runs.finish(run, {
      status: "failed",
      problem: {
        reason: failure.message,
        correction: "Check the parent and model before starting a new request.",
      },
    });
  const startNative = (run: Run, prompt: string) =>
    Effect.gen(function* () {
      const { session } = run;
      delete run.held;
      const request: Request = {
        run,
        prompt,
        admitted: Deferred.makeUnsafe<void>(),
        ownerCleanup: Deferred.makeUnsafe<never, HostError>(),
      };
      const admitted = yield* Effect.result(launch.admit(request));
      if (admitted._tag === "Failure") return failStart(run, admitted.failure);
      session.launch = {
        ...admitted.success,
        releaseOwnerWait: () =>
          Deferred.doneUnsafe(
            request.ownerCleanup,
            Effect.fail(invalidSubagent("The parent is closing.")),
          ),
      };
      const stopped = session.stopping || session.stopped || deps.stopped(session.parent.target);
      const settlement = stopped ? session.launch.cancelAndWait() : session.launch.settled;
      Deferred.doneUnsafe(request.admitted, Effect.void);
      deps.runBackground(settlement.pipe(Effect.map((result) => settle(request, result))));
    });
  const fingerprint = (
    { title, prompt }: SubagentStartInput,
    model: ReturnType<typeof subagentModelSelection>,
  ) =>
    deps.digest(
      new TextEncoder().encode(
        JSON.stringify([
          title,
          prompt,
          model.runtimeKind,
          model.runtimeProfileId,
          model.providerId,
          model.modelId,
          model.variant,
          model.speed,
        ]),
      ),
    );
  const resume = (run: Run, input: SubagentStartInput, reservation: LaunchReservation) =>
    Effect.gen(function* () {
      const {
        session,
        view: { model },
      } = run;
      const { runnerId, transfer } = yield* reservation.wait;
      if (run.outcome || session.stopped || session.stopping) return;
      const { target } = session.parent;
      if (target.runnerId !== runnerId)
        return yield* invalidSubagent("The parent changed runners. Reopen it before delegating.");
      if (transfer) {
        // Match retries of the original request, including an inherited parent profile.
        session.requestFingerprint = fingerprint(
          input,
          subagentModelSelection(target, input.model),
        );
        const runtimeProfileId = yield* transferredProfile(
          transfer,
          model.runtimeKind,
          model.runtimeProfileId,
        );
        run.view = { ...run.view, model: { ...model, runtimeProfileId } };
        runs.changed(run);
      }
      yield* deps.onRunner(
        runnerId,
        Effect.gen(function* () {
          yield* deps.requireEffort(target, run.view.model);
          if (run.outcome || session.stopped || session.stopping) return;
          yield* Effect.uninterruptible(startNative(run, input.prompt));
        }),
      );
    });
  const admit = (
    parent: Conversation,
    input: SubagentStartInput,
    startedAt: number,
    reserve?: ReserveSubagent,
  ) =>
    Effect.gen(function* () {
      const { clientRequestId, title, prompt } = input;
      const model = subagentModelSelection(parent.target, input.model);
      const requestFingerprint = fingerprint(input, model);
      let previous = runs.receipt(parent.chat, clientRequestId);
      if (!previous) {
        const saved = yield* deps.store
          .findLaunch(parent.chat, clientRequestId)
          .pipe(Effect.mapError((cause) => toHostOperationError(cause, "subagent.launch")));
        if (saved) previous = yield* deps.restore(saved);
      }
      if (previous) {
        if (previous.requestFingerprint !== requestFingerprint)
          return yield* invalidSubagent(
            "This request ID belongs to another launch. Use a fresh clientRequestId for new work.",
          );
        return { replay: previous.runs[0]! };
      }
      if (!reserve) yield* deps.requireEffort(parent.target, model);
      if (deps.stopped(parent.target))
        return yield* invalidSubagent(
          "The parent is stopping or stopped. Resume it before delegating.",
        );
      const session = createDelegation(deps.newId(), parent, {
        clientRequestId,
        requestFingerprint,
      });
      const run = createRun(session, {
        title,
        runId: deps.newId(),
        model,
        status: "starting",
        startedAt: new Date(startedAt).toISOString(),
        promptPreview: promptPreview(prompt),
      });
      if (!reserve && input.mode === "wait" && !fitsLaunchFailure(run.view))
        return yield* invalidSubagent(
          "The title and exact model target cannot fit in a 4096-byte correction. Shorten the title or start asynchronously. Keep the IDs intact.",
        );
      const reservation = reserve ? yield* reserve(run.view.runId) : undefined;
      if (reservation) run.held = true;
      runs.register(session);
      runs.begin(run, !reservation && input.mode === "wait");
      if (reservation) {
        deps.runBackground(
          resume(run, input, reservation).pipe(
            Effect.catch((failure) => Effect.sync(() => failStart(run, failure))),
            Effect.ensuring(reservation.release),
          ),
        );
      } else yield* startNative(run, prompt);
      return { run };
    });
  return {
    shutdown: launch.shutdown,
    start: (
      parent: Conversation,
      input: SubagentStartInput,
      startedAt: number,
      reserve?: ReserveSubagent,
    ): Effect.Effect<SubagentStartReply, HostError> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const admission = yield* gate.run(
            handoffChatKey(parent.chat),
            admit(parent, input, startedAt, reserve),
          );
          if (admission.replay) {
            const replay = admission.replay;
            if (replay.historical && !replay.outcome)
              yield* restore(deps.inspect(parent.chat.workspaceId, replay.session.id, true));
            return yield* launchReply({ returned: "replayed", run: statusOf(replay) });
          }
          const { run } = admission;
          // A moving parent must receive its tool reply before its turn can become idle.
          if (!reserve && input.mode === "wait")
            return yield* restore(
              runs.wait(run, startedAt + (input.timeoutMs ?? SESSION_WAIT_TIMEOUT_MS)),
            );
          return {
            returned: "started",
            next: SUBAGENT_RUNNING_NEXT,
            subagentId: run.session.id,
            runId: run.view.runId,
            status: "starting",
          } as const;
        }),
      ),
  };
}
