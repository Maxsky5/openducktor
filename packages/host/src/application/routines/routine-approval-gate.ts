import {
  type AgentSessionLiveEnvelope,
  type AgentSessionLivePendingApprovalRequest,
  type AgentSessionLiveRef,
  type AgentSessionLiveReplyApprovalInput,
  ODT_TOOL_SCHEMAS,
  type OdtRoutineChangeToolName,
  type RoutineApprovalReview,
} from "@openducktor/contracts";
import type { OdtCallerChain } from "@openducktor/contracts/runner-link";
import { agentSessionRefKey } from "@openducktor/core";
import { Deferred, Effect } from "effect";
import { type JSONType, z } from "zod";
import { type HostError, HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { RoutineApprovals } from "../../ports/routine-approvals-port";
import type { ServerRequestPort } from "../../ports/server-request-port";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service.types";
import type { CallerChainResolver } from "../agent-sessions/caller-chain-resolver";
import { McpForwardedToolError } from "../mcp/mcp-host-bridge-errors";
import { toForwardedToolCall } from "../mcp/odt-mcp-tool-forwarding";

type GateError = HostError | McpForwardedToolError;
type Live = Pick<
  AgentSessionLiveStateService,
  "findRuntimeSession" | "holdToolResults" | "publishHostApprovals"
>;

type Answer = { approved: true } | { approved: false; message: string };
type Pending = {
  ref: AgentSessionLiveRef;
  request: AgentSessionLivePendingApprovalRequest;
  answer: Deferred.Deferred<Answer>;
  /** The live session shows the request. Only then does its removal end the call. */
  shown: boolean;
};
type PreparedCall = {
  toolName: OdtRoutineChangeToolName;
  workspaceId: string;
  caller: OdtCallerChain;
  proposal: JSONType;
  review: RoutineApprovalReview;
};
/** A change that the user approved before the harness sent its MCP call. */
type ApprovedCall = { session: string; key: string; call: PreparedCall };

export type RoutineApprovalGate = RoutineApprovals & {
  /** Runs one change tool of the MCP bridge, after the user approved it. */
  invoke(toolName: OdtRoutineChangeToolName, body: JSONType): Effect.Effect<JSONType, GateError>;
  /** Answers a request of this gate. Null: the request belongs to a runtime. */
  reply(input: AgentSessionLiveReplyApprovalInput): Effect.Effect<void, HostError> | null;
  /** Ends the calls of a session that stopped its turn or left. */
  observe(envelope: AgentSessionLiveEnvelope): void;
};

const ROUTINES_PAGE = "Ask the user to make this change on the Routines page of OpenDucktor.";
const SESSION_ENDED = `The session stopped before the user answered, so nothing changed. ${ROUTINES_PAGE}`;
const SESSION_NOT_LIVE = `OpenDucktor cannot ask the user in this session, so nothing changed. ${ROUTINES_PAGE}`;

const refused = (message: string) => new HostValidationError({ field: "approval", message });

const ACTION_TITLES = {
  create: "Create Routine",
  resume: "Resume Routine",
  update: "Edit Routine",
  pause: "Pause Routine",
  delete: "Delete Routine",
} satisfies Record<RoutineApprovalReview["action"], string>;

/** A short text for a notification and for a client that does not know the review. */
const summaryOf = (review: RoutineApprovalReview): string => {
  switch (review.action) {
    case "create":
    case "resume":
      return `${review.details.scheduleText} (${review.details.timeZone}), ${review.details.model}, on ${review.details.runner}.`;
    case "update":
      return `Changes: ${review.changes.map(({ setting }) => setting).join(", ")}.`;
    case "pause":
      return "It no longer runs until you resume it.";
    case "delete":
      return "Its history is deleted. Its sessions stay.";
  }
};

const bodySchema = z.record(z.string(), z.json());

/** The input in the key order of the tool schema, so the same call always has the same text. */
const callKey = (toolName: OdtRoutineChangeToolName, body: JSONType): string | null => {
  const record = bodySchema.safeParse(body);
  if (!record.success) return null;
  const { caller: _caller, workspaceId: _workspaceId, ...input } = record.data;
  const parsed = ODT_TOOL_SCHEMAS[toolName].safeParse(input);
  return parsed.success ? JSON.stringify([toolName, parsed.data]) : null;
};

/**
 * Asks the user before an agent changes a Routine. OpenDucktor owns the request, so no permission
 * setting of a harness approves it. It shows in the live session as any other permission request.
 *
 * The MCP bridge is the one check point: a change runs only with an approval of the same session,
 * tool, and input, and uses it once. A harness that limits the time of an MCP call asks earlier
 * with `approveCall`, and the call then uses that approval.
 */
export const createRoutineApprovalGate = ({
  server,
  callerChains,
  live,
  timeZone,
}: {
  server: ServerRequestPort;
  callerChains: CallerChainResolver;
  /** The live sessions come after the MCP bridge in the setup of the runner. */
  live: () => Live;
  timeZone: () => string;
}): RoutineApprovalGate => {
  const pending = new Map<string, Pending>();
  let approved: ApprovedCall[] = [];

  const request = <Name extends "routine.toolPrepare" | "routine.toolCommit">(
    name: Name,
    input: Parameters<typeof server.request<Name>>[1],
    unknownResult: string,
  ) => {
    let sent = false;
    return server
      .request(name, input, {
        onSend: () => {
          sent = true;
        },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new HostOperationError({
              operation: name,
              message: sent
                ? `${unknownResult} ${cause.message}`
                : `The OpenDucktor server is not reachable, so nothing changed: ${cause.message} Check that OpenDucktor runs, then call the tool again.`,
              cause,
            }),
        ),
      );
  };
  const toolError = (payload: McpForwardedToolError["payload"]) =>
    new McpForwardedToolError({ message: payload.error.message, payload });

  /** Lets the server check the call and describe it. An invalid call fails before any request. */
  const prepare = (
    toolName: OdtRoutineChangeToolName,
    body: JSONType,
  ): Effect.Effect<PreparedCall, GateError> =>
    Effect.gen(function* () {
      const call = yield* toForwardedToolCall(callerChains, toolName, body);
      const result = yield* request(
        "routine.toolPrepare",
        { ...call, timeZone: timeZone() },
        "The OpenDucktor server did not answer, so nothing changed:",
      );
      if (result.status === "error") return yield* toolError(result.payload);
      const { workspaceId, caller } = call;
      // The server accepts only a caller with a live session, in its own workspace.
      if (workspaceId === null || !caller || "rejected" in caller)
        return yield* refused(SESSION_NOT_LIVE);
      const { proposal, review } = result;
      return { toolName, workspaceId, caller, proposal, review };
    });

  const sessionOf = ({ workspaceId, caller }: PreparedCall) =>
    live().findRuntimeSession({
      workspaceId,
      runtimeKind: caller.runtimeKind,
      externalSessionId: caller.sessionChain[0]!,
    });

  const publish = (ref: AgentSessionLiveRef) =>
    Effect.suspend(() => {
      const key = agentSessionRefKey(ref);
      return live().publishHostApprovals(
        ref,
        [...pending.values()]
          .filter((entry) => agentSessionRefKey(entry.ref) === key)
          .map((entry) => entry.request),
      );
    });

  /** Shows the request and waits for the user. An interruption removes the request. */
  const ask = (call: PreparedCall): Effect.Effect<Answer, HostError> =>
    Effect.gen(function* () {
      const ref = yield* sessionOf(call);
      if (!ref) return { approved: false, message: SESSION_NOT_LIVE };
      const { review } = call;
      const requestId = `routine-approval:${crypto.randomUUID()}`;
      const entry: Pending = {
        ref,
        answer: Deferred.makeUnsafe<Answer>(),
        shown: false,
        request: {
          requestId,
          requestType: "runtime_tool",
          title: `${ACTION_TITLES[review.action]} “${review.name}”`,
          summary: summaryOf(review),
          tool: { name: call.toolName, input: toolInputOf(review) },
          mutation: "mutating",
          supportedReplyOutcomes: ["approve_once", "reject"],
          routineReview: review,
        },
      };
      return yield* Effect.acquireUseRelease(
        live()
          .holdToolResults(ref, true)
          .pipe(Effect.tap(() => Effect.sync(() => pending.set(requestId, entry)))),
        () =>
          publish(ref).pipe(
            Effect.flatMap((isLive): Effect.Effect<Answer> => {
              if (!isLive) return Effect.succeed({ approved: false, message: SESSION_NOT_LIVE });
              entry.shown = true;
              return Deferred.await(entry.answer);
            }),
          ),
        () =>
          Effect.suspend(() => {
            pending.delete(requestId);
            // A session that ended needs no update and no release.
            return Effect.all(
              [publish(ref), live().holdToolResults(ref, false)].map((step) =>
                step.pipe(Effect.ignore),
              ),
            );
          }),
      );
    });

  const commit = ({ workspaceId, caller, proposal }: PreparedCall) =>
    Effect.gen(function* () {
      const result = yield* request(
        "routine.toolCommit",
        { workspaceId, caller, proposal },
        "The result of the change is unknown. Read the Routines with odt_list_routines before you call the tool again:",
      );
      if (result.status === "error") return yield* toolError(result.payload);
      return result.payload;
    }).pipe(Effect.uninterruptible);

  /** The approval that `approveCall` got for this exact call of this session. It is used once. */
  const takeApproved = (toolName: OdtRoutineChangeToolName, body: JSONType) =>
    Effect.gen(function* () {
      const key = callKey(toolName, body);
      if (approved.length === 0 || key === null) return null;
      const { caller, workspaceId } = yield* toForwardedToolCall(callerChains, toolName, body);
      if (!caller || "rejected" in caller || workspaceId === null) return null;
      const index = approved.findIndex(
        (entry) =>
          entry.key === key &&
          entry.call.workspaceId === workspaceId &&
          entry.call.caller.runtimeKind === caller.runtimeKind &&
          entry.call.caller.sessionChain[0] === caller.sessionChain[0],
      );
      return index < 0 ? null : approved.splice(index, 1)[0]!.call;
    });

  return {
    approveCall: ({ toolName, workspaceId, caller, input }) =>
      Effect.gen(function* () {
        const fields = bodySchema.safeParse(input);
        // The tool call checks the input again, and then gives its own error to the agent.
        if (!fields.success) return null;
        const body = { ...fields.data, workspaceId, caller };
        const key = callKey(toolName, body);
        if (key === null) return null;
        const prepared = yield* Effect.result(prepare(toolName, body));
        if (prepared._tag === "Failure") return null;
        const call = prepared.success;
        const answer = yield* ask(call);
        if (!answer.approved) return answer.message;
        const ref = yield* sessionOf(call);
        if (!ref) return SESSION_ENDED;
        approved.push({ session: agentSessionRefKey(ref), key, call });
        return null;
      }).pipe(Effect.catch((cause) => Effect.succeed(cause.message))),
    invoke: (toolName, body) =>
      Effect.gen(function* () {
        const ready = yield* takeApproved(toolName, body);
        if (ready) return yield* commit(ready);
        const call = yield* prepare(toolName, body);
        const answer = yield* ask(call);
        if (!answer.approved) return yield* refused(answer.message);
        return yield* commit(call);
      }),
    reply: ({ requestId, outcome, message }) => {
      const entry = pending.get(requestId);
      if (!entry) return null;
      if (outcome !== "approve_once" && outcome !== "reject")
        return Effect.fail(
          new HostValidationError({
            field: "outcome",
            message: "A Routine change can be approved once or rejected.",
          }),
        );
      const note = message?.trim();
      const answer: Answer =
        outcome === "approve_once"
          ? { approved: true }
          : {
              approved: false,
              message: `The user rejected this change, so nothing changed.${note ? ` They said: ${note}` : " Do not ask again unless the user asks for it."}`,
            };
      return Deferred.succeed(entry.answer, answer).pipe(Effect.asVoid);
    },
    observe: (envelope) => {
      if (pending.size === 0 && approved.length === 0) return;
      const removed = envelope.type === "session_removed" ? envelope.ref : null;
      const session = envelope.type === "session_upsert" ? envelope.session : null;
      const ref = removed ?? session?.ref;
      if (!ref) return;
      const key = agentSessionRefKey(ref);
      // An idle session ended the turn of the call, so its approval cannot serve a later call.
      if (removed || session?.activity === "idle")
        approved = approved.filter((entry) => entry.session !== key);
      for (const { shown, answer, ref: owner, request: asked } of pending.values()) {
        if (!shown || agentSessionRefKey(owner) !== key) continue;
        // The live state hides the requests of a session whose turn ended.
        if (session?.pendingApprovals.some(({ requestId }) => requestId === asked.requestId))
          continue;
        Deferred.doneUnsafe(answer, Effect.succeed({ approved: false, message: SESSION_ENDED }));
      }
    },
  };
};

/** The resolved settings as the tool input. Clients that do not know the review show it. */
const toolInputOf = (
  review: RoutineApprovalReview,
): NonNullable<NonNullable<AgentSessionLivePendingApprovalRequest["tool"]>["input"]> => {
  const { action, name } = review;
  if (action === "create" || action === "resume") return { action, name, ...review.details };
  return action === "update" ? { action, name, changes: review.changes } : { action, name };
};
