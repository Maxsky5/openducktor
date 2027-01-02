import type {
  AgentSessionControlSendInput,
  AgentSessionControlSummary,
  AgentSessionUserMessagePart,
  WorkspaceSession,
  WorkspaceSessionLaunchRequest,
  WorkspaceSessionLaunchResult,
} from "@openducktor/contracts";
import type { AgentSessionMcpLaunchPlan } from "@openducktor/core";
import { Effect } from "effect";
import { repositoryScopeForSession } from "../../domain/workspace-sessions/workspace-session-role";
import { type HostError, HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { SessionLaunchRuntimePort } from "../../ports/session-launch-runtime-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { SessionLaunchContext } from "../agent-sessions/session-launch-types";
import { finalizeStartup, updateStartup } from "../agent-sessions/session-startup-progress";
import type { WorkspaceSessionUpdatedPublisher } from "./workspace-session-persistence-callbacks";
import { createWorkspaceSessionRecordReader } from "./workspace-session-record-reader";
import {
  createWorkspaceSessionBind,
  type WorkspaceSessionStartDependencies,
} from "./workspace-session-start";

export type WorkspaceSessionLaunchStartDependencies = WorkspaceSessionStartDependencies & {
  store: Pick<WorkspaceSessionStorePort, "unbindRuntimeSession">;
  commands: Pick<SessionLaunchRuntimePort, "sendUserMessage">;
  publishUpdated: WorkspaceSessionUpdatedPublisher;
};

type Attempt = SessionLaunchContext<WorkspaceSessionLaunchRequest, WorkspaceSessionLaunchResult>;
type FirstMessage = {
  parts: AgentSessionUserMessagePart[];
  mcpPlan: AgentSessionMcpLaunchPlan | undefined;
};
/** A saved session and its new runtime session. */
type Bound = { record: WorkspaceSession; summary: AgentSessionControlSummary };

/** The last phase of a launch: it starts the saved session and sends its first message. */
export const createWorkspaceSessionLaunchStart = (
  deps: WorkspaceSessionLaunchStartDependencies,
) => {
  const { recordFor } = createWorkspaceSessionRecordReader(deps);
  const bindSession = createWorkspaceSessionBind(deps);

  return (attempt: Attempt, saved: WorkspaceSession, { parts, mcpPlan }: FirstMessage) => {
    const { request } = attempt;
    const ref = { workspaceId: request.workspaceId, sessionId: saved.id };
    const readSaved = recordFor(ref).pipe(Effect.map(({ session }) => session));
    const runtimeRefOf = ({ summary }: Bound) => ({
      runnerId: summary.runnerId,
      workspaceId: request.workspaceId,
      runtimeKind: summary.runtimeKind,
      workingDirectory: summary.workingDirectory,
      externalSessionId: summary.externalSessionId,
    });
    const showInResult = (record: WorkspaceSession) => {
      attempt.setResultFields({ record });
      if (record.selectedModel) attempt.setResultFields({ model: record.selectedModel });
    };
    /** Starts the runtime session, and holds it as running until the launch settles. */
    const bind = (hidden: boolean, onBound: (bound: Bound) => void) =>
      Effect.gen(function* () {
        yield* attempt.checkCanceled();
        const { session: record, runtimeSession: summary } = yield* bindSession(ref, {
          beforeBind: attempt.checkCanceled,
          hidden,
          onBound: (record, summary) => {
            onBound({ record, summary });
            return attempt.createdSession(request.workspaceId, summary, { hold: true });
          },
          workStartGuard: { assertCurrent: attempt.assertCurrent },
          mcpPlan,
        });
        if (summary === null)
          return yield* new HostValidationError({
            field: "workspaceSessionLaunch",
            message: "The saved session already has a runtime session. Open it to send a message.",
          });
        return { record, summary };
      });
    const connectClients = (bound: Bound) =>
      deps
        .publishUpdated(request.workspaceId, bound.record)
        .pipe(Effect.andThen(finalizeStartup(runtimeRefOf(bound))));
    const sendFirst = (bound: Bound) => {
      const input: AgentSessionControlSendInput = {
        ...runtimeRefOf(bound),
        sessionScope: repositoryScopeForSession(request.workspaceId, bound.record.roleSnapshot?.id),
        parts,
        delivery: "new_turn",
      };
      return attempt.send(request.parts, (options) =>
        deps.commands.sendUserMessage(input, options),
      );
    };

    /** The clients see the runtime session before the send. */
    const inCheckout = Effect.gen(function* () {
      const bound = yield* bind(false, ({ record }) => showInResult(record));
      yield* connectClients(bound);
      yield* sendFirst(bound);
      attempt.setResultFields({ record: yield* readSaved });
    });

    const showBound = ({ summary }: Bound) =>
      Effect.gen(function* () {
        // The accepted message can have changed the record, for example its title.
        const record = yield* readSaved;
        showInResult(record);
        yield* updateStartup((progress) =>
          progress.ownership({
            state: "saved",
            target: { kind: "workspace", record, runtimeSession: summary },
          }),
        );
        yield* connectClients({ record, summary });
      });
    /** Releases the runtime session and removes it from the record. */
    const undo = (bound: Bound) =>
      Effect.uninterruptible(
        deps.operationGate.run(
          ref,
          Effect.gen(function* () {
            yield* deps.live.releaseSession(runtimeRefOf(bound));
            const { externalSessionId } = bound.summary;
            yield* deps.store.unbindRuntimeSession({ ...ref, externalSessionId });
            attempt.forgetSession();
          }),
        ),
      );
    /**
     * The clients see the runtime session only after the runtime took the message. When the runtime
     * certainly did not take it, the session is unstarted again, because a runtime can refuse to
     * reopen a session without a message. Its empty folder then goes, and a retry creates both
     * again. `setKept` tells that a folder with a runtime session stays after a failure.
     */
    const inSessionFolder = (setKept: (kept: boolean) => void) =>
      Effect.gen(function* () {
        const started: StartedSession = { bound: null };
        const sent = yield* Effect.result(
          bind(true, (bound) => {
            started.bound = bound;
            setKept(true);
          }).pipe(Effect.flatMap(sendFirst)),
        );
        const { bound } = started;
        if (!bound) return yield* Effect.fromResult(sent);
        if (sent._tag === "Success") return yield* showBound(bound);
        // The startup trace shows a failed connection, and the result keeps the first failure.
        const showAfterFailure = Effect.result(showBound(bound));
        if (!attempt.isUnsent()) {
          yield* showAfterFailure;
          return yield* Effect.fail(sent.failure);
        }
        const undone = yield* Effect.result(undo(bound));
        if (undone._tag === "Success") {
          setKept(false);
          return yield* Effect.fail(sent.failure);
        }
        yield* showAfterFailure;
        return yield* undoFailed(sent.failure, undone.failure, bound.summary.workingDirectory);
      });
    return { inCheckout, inSessionFolder };
  };
};

type StartedSession = { bound: Bound | null };

const undoFailed = (send: Error, undo: Error, folder: string): HostError =>
  new HostOperationError({
    operation: "workspaceSession.start.undo",
    message: `${send.message} OpenDucktor could not release the started session, so its folder stays: ${folder}. ${undo.message}`,
    cause: { send, undo },
  });
