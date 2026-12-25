import type {
  AgentSessionBackgroundTaskStopInput,
  AgentToolDenialSource,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import {
  AgentSessionMessageAcceptanceUnknownError,
  AgentSessionMessageRefusedError,
  AgentSessionTurnActiveError,
  agentSessionRefsEqual,
  goalCommandStartsWork,
  resolveRuntimeGoalAvailability,
  runnerWorkspaceKey,
} from "@openducktor/core";
import type {
  OpenCodeClient,
  SessionActiveOutput,
  SessionInfo,
  SessionMessageInfo,
  V2Event,
} from "@opencode/client";
import { isDeepStrictEqual } from "node:util";
import {
  isManualSessionCompactionSlashCommand,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type AgentSessionAuthorizedRoot,
} from "@openducktor/contracts";
import type {
  AgentEvent,
  ManagedMcpServerResolver,
  AgentCatalogPort,
  AgentSessionHistoryPort,
  AgentSessionMcpStatusPort,
  AgentSessionQueryParentPort,
  AgentWorkspaceInspectionPort,
  RuntimeSessionImportPort,
  SessionRef,
} from "@openducktor/core";
import {
  OpenCodeOperationError,
  operationError,
  type OpenCodeRequestDraft,
} from "./opencode-client";
import { createOpenCodeGenerationModels } from "./opencode-generation-model";
import { createOpenCodeCatalogReadiness } from "./opencode-catalog-readiness";
import { readCatalog } from "./opencode-catalog";
import { createOpenCodeMcpBridge } from "./opencode-mcp-bridge";
import { createOpenCodeMcpActivations } from "./opencode-mcp-activations";
import {
  OpencodeSdkAdapter,
  type OpenCodeGoalControlInput,
  type OpenCodeSessionBinding,
} from "./opencode-sdk-adapter";
import {
  OPENCODE_GOAL_CHANGED_EVENT,
  readOpenCodeGoal,
  readOpenCodeGoalChange,
} from "./opencode-goals";
import { computeOpenCodeSessionMcpDenyRules, installOpenCodePolicy } from "./opencode-permissions";
import { createOpenCodeBackgroundSession } from "./opencode-background-session";
import {
  permissionDecision,
  projectApproval,
  projectQuestion,
  replyForm,
} from "./opencode-pending";
import {
  iso,
  selectedModel,
  readMessages,
  projectVisibleInboxUser,
  projectContextUsage,
} from "./opencode-message-projection";
import { OpenCodeLiveMessageProjector } from "./opencode-live-message-projector";
import {
  openCodeCopiedPrefix,
  openCodeTurnRateCandidates,
  readOpenCodeRateEvidence,
} from "./opencode-turn-generation-rate";
import { readOpenCodeTranscript } from "./opencode-session-transcript";
import type {
  OpencodeKeptSession,
  OpencodeShownSession,
  OpencodeRuntimeSnapshotRead,
  OpencodeRuntimeSnapshotSource,
  OpencodeRuntimeSnapshotFailure,
} from "./live-session-snapshots";
import type {
  OpencodeSessionRuntimeSignal,
  OpencodeSessionContextUsage,
} from "./opencode-session-runtime-signals";
import { createOpenCodeAgentAssets, type OpenCodeAgentAssets } from "./opencode-agent-assets";
import type {
  OpenCodeRuntimeConnection,
  OpencodeSdkAdapterOptions,
  ReadOpencodeDirectory,
} from "./types";

export type PrepareOpencodeSessionRuntimeInput = {
  readonly runtimeId: string;
  readonly runtimeEndpoint: string;
  readonly connection: OpenCodeRuntimeConnection;
  readonly globalConfigDirectory?: string;
  readonly signal?: AbortSignal;
};
export type OpencodeNativeApprovalReply = {
  onIssued?: (() => void) | undefined;
  /** The host rejects the prompt for the read-only role, not for the user. */
  denialSource?: Extract<AgentToolDenialSource, "read_only_role"> | undefined;
  ref: SessionRef;
  nativeRequestId: string;
  outcome: import("@openducktor/contracts").RuntimeApprovalReplyOutcome;
  message?: string;
};
export type OpencodeNativeQuestionReply = {
  ref: SessionRef;
  nativeRequestId: string;
  answers: string[][];
};
export type OpencodeSessionRuntimeConnection = Pick<
  OpencodeSdkAdapter,
  | "startSession"
  | "resumeSession"
  | "continueInterruptedTurn"
  | "forkSession"
  | "sendUserMessage"
  | "updateSessionModel"
  | "updateSessionTitle"
  | "generateText"
  | "generateJson"
> & {
  /** Interrupts the conversation and stops the background work of its session tree. */
  stopSession: (ref: SessionRef) => Promise<void>;
  releaseSession: (ref: SessionRef) => Promise<void>;
  /** Runs one native goal action. */
  controlGoal: (
    input: OpenCodeGoalControlInput,
    options?: { onSent?: (() => void) | undefined },
  ) => Promise<void>;
  /**
   * Reads the linked conversations of a workspace. `shown` has what the caller shows for each
   * conversation with a current snapshot. The read keeps a root when the caller has its whole tree,
   * no event of the tree failed, and OpenCode reports the activity and approvals that it shows.
   */
  readSessionSources: (
    workspace: RunnerWorkspaceRef,
    roots?: AgentSessionAuthorizedRoot[],
    shown?: ReadonlyMap<string, OpencodeShownSession>,
  ) => Promise<OpencodeRuntimeSnapshotRead>;
  loadContextUsage: (ref: SessionRef) => Promise<OpencodeSessionContextUsage | null>;
  replyApproval: (input: OpencodeNativeApprovalReply) => Promise<void>;
  replyQuestion: (input: OpencodeNativeQuestionReply) => Promise<void>;
  /**
   * Stops one background task of the session tree of the ref. A task that does not run there
   * gives success with no native call.
   */
  stopBackgroundTask: (input: AgentSessionBackgroundTaskStopInput) => Promise<void>;
  agentAssets: OpenCodeAgentAssets;
};
export type PreparedOpencodeSessionRuntime = {
  readonly sessionImport: RuntimeSessionImportPort;
  readonly queries: AgentCatalogPort &
    AgentSessionHistoryPort &
    AgentWorkspaceInspectionPort &
    AgentSessionQueryParentPort &
    AgentSessionMcpStatusPort;
  readonly connection: OpencodeSessionRuntimeConnection;
  readonly startForwarding: (
    listener: (signal: OpencodeSessionRuntimeSignal) => void | Promise<void>,
  ) => Promise<void>;
  readonly release: () => Promise<void>;
};
export type PrepareOpencodeSessionRuntime = (
  input: PrepareOpencodeSessionRuntimeInput,
) => Promise<PreparedOpencodeSessionRuntime>;

const sessionImportMetadata = (detail: SessionInfo) => ({
  externalSessionId: detail.id,
  runtimeKind: "opencode" as const,
  workingDirectory: detail.location.directory,
  title: detail.title ?? null,
  updatedAt: detail.time.updated,
});

const RESTORE_OPERATION = "restore the linked conversation";
const READ_OPERATION = "read the conversation";

/** The fields of a conversation that native events change. */
const eventFields = ({ title, revert, model, agent }: SessionInfo) => ({
  title,
  revert,
  model,
  agent,
});

/** The conversation that a native event belongs to. */
const eventSessionId = (event: V2Event): string | undefined =>
  event.type === "form.created"
    ? event.data.form.sessionID
    : "sessionID" in event.data
      ? event.data.sessionID
      : undefined;

export const createPrepareOpencodeSessionRuntime =
  (
    options: OpencodeSdkAdapterOptions & {
      readDirectory: ReadOpencodeDirectory;
      /** Tells if a linked directory exists. It does not wait for a change of the worktree. */
      directoryExists: (directory: string) => Promise<boolean>;
      resolveMcpServerConfig: ManagedMcpServerResolver;
      /** OpenCode runs `generate.*` in the location of its global config directory. */
      globalConfigDirectory: string;
    },
  ): PrepareOpencodeSessionRuntime =>
  async (input) => {
    if (
      input.connection.runtimeId !== input.runtimeId ||
      input.connection.endpoint !== input.runtimeEndpoint
    )
      throw operationError(
        {},
        "connect to the runtime",
        "identity_mismatch",
        "The private connection does not match the selected runtime route.",
      );
    // A runtime operation has no workspace.
    const runtimeIdentity = {};
    const runtimeConnection = input.connection;
    const toRedactedFault = (cause: unknown) => {
      const error = requester.redactError(cause);
      return error instanceof OpenCodeOperationError
        ? {
            error,
            message: error.message,
            runtimeOperationFailure: error.failure?.runtimeOperationFailure,
          }
        : { error, message: error.message, runtimeOperationFailure: undefined };
    };
    const abort = new AbortController();
    const abortFromHost = () => abort.abort();
    input.signal?.addEventListener("abort", abortFromHost, { once: true });
    if (input.signal?.aborted) abort.abort();
    let released = false;
    let listener: ((signal: OpencodeSessionRuntimeSignal) => void | Promise<void>) | undefined;
    let delivery = Promise.resolve();
    let processing = Promise.resolve();
    const pending: OpencodeSessionRuntimeSignal[] = [];
    const projectors = new Map<string, OpenCodeLiveMessageProjector>();
    const rateReads = new Map<string, AbortController>();
    const cancelRateRead = (sessionID: string) => {
      rateReads.get(sessionID)?.abort();
      rateReads.delete(sessionID);
    };
    const nativeRunning = new Set<string>();
    type AwaitingTurn = {
      ref: SessionRef;
      submitted: boolean;
      customCommand: boolean;
      inboxId?: string;
      consumedInboxIds: Set<string>;
    };
    const awaitingTurns = new Map<string, Set<AwaitingTurn>>();
    let failure: Error | undefined;
    const emit = (signal: OpencodeSessionRuntimeSignal) => {
      if (released) return;
      if (!listener) {
        pending.push(signal);
        return;
      }
      const target = listener;
      delivery = delivery
        .then(() => (released || (failure && signal.type !== "fault") ? undefined : target(signal)))
        .then(() => undefined)
        .catch((cause) => {
          fail(cause);
          abort.abort();
        });
    };
    const settleTurn = (turn: AwaitingTurn): boolean => {
      const turns = awaitingTurns.get(turn.ref.externalSessionId);
      if (!turns?.delete(turn)) return false;
      if (turns.size === 0) awaitingTurns.delete(turn.ref.externalSessionId);
      return true;
    };
    const reportActivity = (ref: SessionRef): void => {
      const working =
        nativeRunning.has(ref.externalSessionId) || awaitingTurns.has(ref.externalSessionId);
      const event: Extract<AgentEvent, { type: "session_status" }> = {
        type: "session_status",
        externalSessionId: ref.externalSessionId,
        timestamp: iso(Date.now()),
        status: working ? { type: "busy", message: null } : { type: "idle" },
      };
      // Background work keeps the session running after its reply ends.
      if (background.hasWork(ref.externalSessionId)) {
        event.status = { type: "busy", message: null };
        event.foregroundTurnActive = working;
      }
      emit({ type: "session_event", externalSessionId: ref.externalSessionId, event });
    };
    const fail = (cause: unknown) => {
      if (released || failure) return;
      const redacted = toRedactedFault(cause);
      failure = redacted.error;
      background.close(failure);
      controller.close();
      const fault = {
        type: "fault" as const,
        message: `OpenCode live event observation failed: ${redacted.message}`,
      };
      emit(
        redacted.runtimeOperationFailure
          ? { ...fault, runtimeOperationFailure: redacted.runtimeOperationFailure }
          : fault,
      );
    };
    /**
     * The conversations that the last read of their tree found, or that started after it. While a
     * root is here, its tree applied every native event since that read.
     */
    const observed = new Set<string>();
    /** The live events of the session did not all apply, so the next refresh reads its tree. */
    const readTreeAgain = (sessionID: string): void => {
      for (const id of background.chain(sessionID)) observed.delete(id);
    };
    /**
     * The conversations with a failed approval reply. OpenCode publishes a reply before it saves the
     * grant, so the event can remove an approval that still waits, also after a later read. No event
     * tells when that is over, so each refresh reads the tree.
     */
    const failedReplies = new Set<string>();
    const failSession = (externalSessionId: string, cause: unknown) => {
      readTreeAgain(externalSessionId);
      const redacted = toRedactedFault(cause);
      const fault = {
        type: "session_fault" as const,
        externalSessionId,
        message: redacted.message,
      };
      emit(
        redacted.runtimeOperationFailure
          ? { ...fault, runtimeOperationFailure: redacted.runtimeOperationFailure }
          : fault,
      );
    };
    /** The conversations whose live events stopped applying, until a read seeds them again. */
    const faulted = new Set<string>();
    let controller: OpencodeSdkAdapter;
    const isClosed = () => released || abort.signal.aborted;
    const mcpBridge = createOpenCodeMcpBridge({
      client: () => controller.client,
      resolveMcpServerConfig: options.resolveMcpServerConfig,
      // The bridge installs a server only after the connection verified the server below.
      serverVersion: () => info.version,
      isClosed,
    });
    const mcpActivations = createOpenCodeMcpActivations({
      client: () => controller.client,
      runtimeIdentity,
      isClosed,
    });
    const generationModels = createOpenCodeGenerationModels({
      client: () => controller.client,
      globalConfigDirectory: input.globalConfigDirectory ?? options.globalConfigDirectory,
      isClosed,
    });
    abort.signal.addEventListener("abort", () => {
      mcpBridge.close();
      mcpActivations.close();
      generationModels.close();
    });
    controller = new OpencodeSdkAdapter(runtimeConnection, options, {
      readDirectory: options.readDirectory,
      ensureMcp: mcpBridge.ensure,
      restoreMcp: mcpBridge.restore,
      activateMcp: mcpActivations.activate,
      restoreMcpActivations: mcpActivations.restoreForSession,
      releaseMcpActivations: mcpActivations.releaseSessions,
      protectedMcpServersForDirectory: mcpActivations.protectedServersForDirectory,
      awaitGenerationModel: generationModels.awaitModel,
      projectHistory: (sessionID, messages, inbox, rateEvidence) =>
        (
          projectors.get(sessionID) ?? new OpenCodeLiveMessageProjector(false, requester.redact)
        ).projectHistory(messages, inbox, rateEvidence),
      admitted: (binding) => {
        // The events of a faulted conversation apply again only after a read of it.
        if (!faulted.has(binding.detail.id) && !projectors.has(binding.detail.id))
          projectors.set(
            binding.detail.id,
            new OpenCodeLiveMessageProjector(legacyTurnBoundaries, requester.redact),
          );
      },
    });
    const { requester } = controller;
    const { client } = requester;
    const background = createOpenCodeBackgroundSession({
      requester,
      parentOf: (sessionID) => controller.bindings.get(sessionID)?.detail.parentID,
      emit,
      isReplying: (sessionID) => nativeRunning.has(sessionID) || awaitingTurns.has(sessionID),
    });
    /**
     * An event that the adapter cannot apply to one conversation stops the observation of that
     * conversation only. The other conversations of the runtime keep their live updates, and a
     * read of the conversation, such as a reload, observes it again.
     */
    const faultSession = (sessionID: string, cause: unknown) => {
      const redacted = toRedactedFault(cause);
      readTreeAgain(sessionID);
      faulted.add(sessionID);
      cancelRateRead(sessionID);
      projectors.delete(sessionID);
      nativeRunning.delete(sessionID);
      background.lose(sessionID, redacted.error);
      const fault = {
        type: "session_fault" as const,
        externalSessionId: sessionID,
        message: redacted.message,
        statusUnavailable: true as const,
        backgroundTrackingLost: true as const,
      };
      emit(
        redacted.runtimeOperationFailure
          ? { ...fault, runtimeOperationFailure: redacted.runtimeOperationFailure }
          : fault,
      );
    };
    abort.signal.addEventListener("abort", () => controller.close(), { once: true });
    if (abort.signal.aborted) controller.close();
    const catalogReadiness = createOpenCodeCatalogReadiness(requester, abort.signal);
    const info = await requester.request(runtimeIdentity, "verify the V2 server", () =>
      client.server.info(),
    );
    if (!info.version.startsWith("2."))
      throw requester.operationError(
        runtimeIdentity,
        "connect to the V2 server",
        "runtime_unavailable",
        "The selected executable does not provide OpenCode V2.",
        "Install OpenCode V2 or select its executable in runtime settings.",
      );
    // Goals come from a built-in plugin of newer servers. An older server gets no goal call.
    const goals = resolveRuntimeGoalAvailability(OPENCODE_RUNTIME_DESCRIPTOR, info.version);

    const legacyTurnBoundaries = /^2\.0\.[0-2](?:$|[-+])/.test(info.version);

    const readRateEvidence = (
      binding: OpenCodeSessionBinding,
      projector: OpenCodeLiveMessageProjector,
      messages: SessionMessageInfo[],
      candidates: ReturnType<typeof openCodeTurnRateCandidates>,
    ): void => {
      const { id } = binding.detail;
      const read = new AbortController();
      const signal = AbortSignal.any([read.signal, abort.signal]);
      rateReads.set(id, read);
      const settle = (apply: () => void) => {
        if (signal.aborted) return;
        processing = processing.then(() => {
          if (rateReads.get(id) !== read) return;
          rateReads.delete(id);
          if (signal.aborted || projectors.get(id) !== projector) return;
          try {
            apply();
          } catch (cause) {
            faultSession(id, cause);
          }
        });
      };

      // Only the evidence update joins the observation queue. The native log can take longer.
      void requester
        .request(binding.ref, "read turn generation rate evidence", () =>
          readOpenCodeRateEvidence(
            client,
            binding.detail,
            messages,
            () => readMessages(client, id, signal),
            candidates,
            signal,
          ),
        )
        .then(
          ({ rates }) =>
            settle(() => {
              for (const event of projector.applyRateEvidence(id, rates))
                emit({
                  type: "session_event",
                  externalSessionId: id,
                  event,
                  provenance: "baseline",
                });
            }),
          (cause: unknown) => settle(() => faultSession(id, cause)),
        );
    };

    /** A conversation without a native title has the runtime label, as on a control result. */
    const snapshotTitle = ({ detail }: OpenCodeSessionBinding): string =>
      detail.title || OPENCODE_RUNTIME_DESCRIPTOR.label;
    const source = (
      binding: OpenCodeSessionBinding,
      parentExternalSessionId?: string,
    ): Promise<OpencodeRuntimeSnapshotSource> => {
      const sessionID = binding.detail.id;
      // A read observes a faulted conversation again from a new projector, as its first read does.
      // The events during the read apply to that projector, and a failed read faults it again.
      const refault = faulted.delete(sessionID);
      if (refault)
        projectors.set(
          sessionID,
          new OpenCodeLiveMessageProjector(legacyTurnBoundaries, requester.redact),
        );
      const read = readSource(binding, parentExternalSessionId);
      return refault
        ? read.catch((cause: unknown) => {
            faulted.add(sessionID);
            projectors.delete(sessionID);
            throw cause;
          })
        : read;
    };
    /** Takes the running state of a conversation from the active list of the server. */
    const takeActivity = (sessionID: string, active: SessionActiveOutput): boolean => {
      const running = active[sessionID] !== undefined;
      if (running) nativeRunning.add(sessionID);
      else nativeRunning.delete(sessionID);
      return running;
    };
    const readSource = (
      binding: OpenCodeSessionBinding,
      parentExternalSessionId?: string,
    ): Promise<OpencodeRuntimeSnapshotSource> =>
      requester.request(binding.ref, READ_OPERATION, async () => {
        const [active, approvals, forms, location, inbox, messages, goal] = await Promise.all([
          client.session.active(),
          client.permission.list({ sessionID: binding.detail.id }),
          client.session.form.list({ sessionID: binding.detail.id }),
          client.location.get({ location: { directory: binding.ref.workingDirectory } }),
          client.session.inbox.list({ sessionID: binding.detail.id }),
          readOpenCodeTranscript(client, binding.detail),
          // A child session starts with no goal, and the plugin reports later changes live.
          goals.available && parentExternalSessionId === undefined
            ? readOpenCodeGoal(client, binding.detail.id, binding.ref.workingDirectory)
            : undefined,
        ]);
        if (location.directory !== binding.ref.workingDirectory)
          throw requester.operationError(
            binding.ref,
            "read the conversation",
            "identity_mismatch",
            "The native location does not match the linked directory.",
          );
        const { detail } = binding;
        const projector = projectors.get(detail.id)!;
        const copiedPrefix = openCodeCopiedPrefix(detail, messages);
        const rateCandidates = legacyTurnBoundaries
          ? undefined
          : openCodeTurnRateCandidates(messages, copiedPrefix, true);
        cancelRateRead(detail.id);
        // Delivery events contain only IDs, so retained payloads must survive snapshot reads.
        const retractedIds = new Set(
          projector.seed(messages, rateCandidates?.keys(), copiedPrefix),
        );
        // A prompt raised before this read has no live ask event.
        for (const request of approvals)
          if (request.source?.type === "tool")
            projector.recordApprovalAsk(request.id, request.source.id);
        for (const item of inbox) {
          if (item.sessionID !== binding.detail.id)
            throw requester.operationError(
              binding.ref,
              "read queued messages",
              "identity_mismatch",
              "The native inbox contains an item from another conversation.",
            );
          projector.inbox.set(item.id, item);
        }
        projector.updateProjectionContext();
        const queuedIds = new Set(inbox.map((item) => item.id));
        projector.leftInbox.clear();
        for (const item of projector.inbox.values()) {
          if (queuedIds.has(item.id)) continue;
          projector.leftInbox.add(item.id);
          if (item.type === "user" && !projector.messages.has(item.id)) retractedIds.add(item.id);
        }
        for (const turn of awaitingTurns.get(binding.detail.id) ?? []) {
          if (turn.inboxId !== undefined && !queuedIds.has(turn.inboxId)) settleTurn(turn);
          else if (turn.submitted && !turn.customCommand && turn.inboxId === undefined)
            for (const id of retractedIds) turn.consumedInboxIds.add(id);
        }
        if (retractedIds.size > 0)
          emit({
            type: "session_event",
            externalSessionId: binding.detail.id,
            provenance: "baseline",
            event: {
              type: "transcript_retracted",
              externalSessionId: binding.detail.id,
              timestamp: iso(Date.now()),
              messageIds: [...retractedIds],
            },
          });
        const snapshot: OpencodeRuntimeSnapshotSource = {
          runnerId: binding.ref.runnerId,
          workspaceId: binding.ref.workspaceId,
          externalSessionId: binding.detail.id,
          workingDirectory: binding.ref.workingDirectory,
          sessionAssociation: binding.scope,
          title: snapshotTitle(binding),
          startedAt: iso(binding.detail.time.created),
          runtimeActivity:
            takeActivity(binding.detail.id, active) || awaitingTurns.has(binding.detail.id)
              ? "running"
              : "idle",
          contextUsage: projectContextUsage(messages, binding.detail.revert?.messageID),
          pendingApprovals: approvals.map((request) =>
            projectApproval(request, location.project.directory),
          ),
          pendingQuestions: forms.map(projectQuestion),
          queuedMessages: inbox.flatMap((item) => projectVisibleInboxUser(item)),
        };
        if (goal !== undefined) snapshot.goal = goal;
        if (parentExternalSessionId) snapshot.parentExternalSessionId = parentExternalSessionId;
        if (rateCandidates?.size) readRateEvidence(binding, projector, messages, rateCandidates);
        return snapshot;
      });
    /** The authorized roots of each workspace, by `runnerWorkspaceKey`. */
    const authorizedByWorkspace = new Map<string, AgentSessionAuthorizedRoot[]>();
    const admittedRoots = new Map<string, AgentSessionAuthorizedRoot>();
    const rootOf = (sessionID: string): string => background.chain(sessionID).at(-1) ?? sessionID;
    /** The conversations of the kept trees, with the fields that only a read gives the caller. */
    const keptSessions = (roots: ReadonlySet<string>): OpencodeKeptSession[] =>
      [...controller.bindings.values()]
        .filter(({ detail }) => observed.has(detail.id) && roots.has(rootOf(detail.id)))
        .map((binding) => ({
          runnerId: binding.ref.runnerId,
          workspaceId: binding.ref.workspaceId,
          externalSessionId: binding.detail.id,
          workingDirectory: binding.ref.workingDirectory,
          title: snapshotTitle(binding),
          queuedMessages: projectors.get(binding.detail.id)?.queuedMessages() ?? [],
        }));
    const restoreSources = async (
      workspace?: RunnerWorkspaceRef,
      roots?: AgentSessionAuthorizedRoot[],
      shown?: ReadonlyMap<string, OpencodeShownSession>,
      awaiting?: ReadonlySet<string>,
    ): Promise<OpencodeRuntimeSnapshotRead> => {
      if (released)
        throw requester.operationError(
          workspace ?? runtimeIdentity,
          "read live conversations",
          "runtime_unavailable",
          "The owned runtime was released.",
        );
      const workspaceKey = workspace ? runnerWorkspaceKey(workspace) : undefined;
      const inWorkspace = (root: AgentSessionAuthorizedRoot) =>
        workspaceKey === undefined || runnerWorkspaceKey(root) === workspaceKey;
      if (workspaceKey !== undefined && roots) {
        if (!roots.every(inWorkspace))
          throw new Error("The requested OpenCode roots belong to another workspace.");
        authorizedByWorkspace.set(workspaceKey, [...roots]);
      }
      const authorized = [...authorizedByWorkspace.values()].flat().filter(inWorkspace);
      const selected = new Map<string, AgentSessionAuthorizedRoot>(
        authorized.map((root) => [root.externalSessionId, root]),
      );
      for (const root of admittedRoots.values())
        if (inWorkspace(root)) selected.set(root.externalSessionId, root);
      const result: OpencodeRuntimeSnapshotRead = { sources: [], failures: [] };
      const uncertainRoots = new Set([...failedReplies].map(rootOf));
      const canKeep = (root: AgentSessionAuthorizedRoot): boolean => {
        const binding = controller.bindings.get(root.externalSessionId);
        return (
          observed.has(root.externalSessionId) &&
          !uncertainRoots.has(root.externalSessionId) &&
          binding !== undefined &&
          agentSessionRefsEqual(binding.ref, root) &&
          isDeepStrictEqual(binding.scope, root.sessionScope)
        );
      };
      const showsActivity = (sessionID: string, active: SessionActiveOutput): boolean => {
        const running = takeActivity(sessionID, active) || awaiting?.has(sessionID) === true;
        return shown?.get(sessionID)?.running === running;
      };
      const reportFailure = (ref: SessionRef, cause: unknown): void => {
        const redacted = toRedactedFault(cause);
        const failure: OpencodeRuntimeSnapshotFailure = {
          runnerId: ref.runnerId,
          workspaceId: ref.workspaceId,
          externalSessionId: ref.externalSessionId,
          workingDirectory: ref.workingDirectory,
          message: redacted.message,
        };
        if (redacted.runtimeOperationFailure)
          failure.runtimeOperationFailure = redacted.runtimeOperationFailure;
        result.failures.push(failure);
      };
      const seen = new Set<string>();
      const visit = async (
        ref: SessionRef,
        scope: AgentSessionAuthorizedRoot["sessionScope"],
        parent?: string,
      ): Promise<void> => {
        if (seen.has(ref.externalSessionId)) return;
        seen.add(ref.externalSessionId);
        try {
          const detail = await controller.readSession(ref, RESTORE_OPERATION);
          if (parent && detail.parentID !== parent)
            throw requester.operationError(
              ref,
              "restore a child conversation",
              "identity_mismatch",
              "The native child belongs to another parent.",
            );
          const binding = controller.admit(ref, scope, detail);
          // A release or a fault during the read removes the conversation again.
          observed.add(detail.id);
          result.sources.push(await source(binding, parent));
          await requester.request(ref, "list child conversations", async () => {
            let cursor: string | undefined;
            const cursors = new Set<string>();
            do {
              const children = await client.session.list({
                parentID: detail.id,
                limit: 100,
                ...(cursor ? { cursor } : { order: "asc" }),
              });
              for (const child of children.data)
                await visit({ ...ref, externalSessionId: child.id }, scope, detail.id);
              cursor = children.cursor.next ?? undefined;
              if (cursor && cursors.has(cursor))
                throw new Error("OpenCode repeated a child-session cursor.");
              if (cursor) cursors.add(cursor);
            } while (cursor);
          });
        } catch (cause) {
          reportFailure(ref, cause);
        }
      };
      const linked = [...selected.values()];
      const kept = new Set<string>();
      const candidates = shown?.size ? linked.filter(canKeep) : [];
      if (candidates.length > 0) {
        // One request for all roots. The list has every running conversation of the server.
        let listing: Promise<SessionActiveOutput> | undefined;
        const listActive = () => (listing ??= client.session.active());
        const approvalLists = new Map<string, Promise<ReadonlySet<string>>>();
        const listApprovals = (directory: string): Promise<ReadonlySet<string>> => {
          const known = approvalLists.get(directory);
          if (known) return known;
          const list = client.permission.request
            .list({ location: { directory } })
            .then(({ data }) => new Set(data.map((request) => request.id)));
          approvalLists.set(directory, list);
          return list;
        };
        const trees = Map.groupBy(observed, rootOf);
        /** Tells if the caller shows the activity and the approvals that OpenCode reports. */
        const showsTree = async (root: AgentSessionAuthorizedRoot): Promise<boolean> => {
          const tree = trees.get(root.externalSessionId) ?? [];
          const active = await requester.request(root, READ_OPERATION, listActive);
          const differing = tree.filter((id) => !showsActivity(id, active));
          if (differing.length > 0) return false;
          const approvals = tree.flatMap((id) => shown?.get(id)?.approvals ?? []);
          if (approvals.length === 0) return true;
          // OpenCode sends no event for an approval that ends with its script or plugin.
          const pending = await requester.request(root, READ_OPERATION, () =>
            listApprovals(root.workingDirectory),
          );
          return approvals.every((id) => pending.has(id));
        };
        await Promise.all(
          candidates.map(async (root) => {
            const rootID = root.externalSessionId;
            try {
              await controller.requireDirectory(root, RESTORE_OPERATION, options.directoryExists);
              if (await showsTree(root)) kept.add(rootID);
            } catch (cause) {
              // This failure is the result of the root, so the read does not visit it.
              seen.add(rootID);
              observed.delete(rootID);
              reportFailure(root, cause);
            }
          }),
        );
      }
      for (const root of linked) {
        const rootID = root.externalSessionId;
        if (kept.has(rootID)) continue;
        const failures = result.failures.length;
        await visit(root, root.sessionScope);
        if (result.failures.length > failures) observed.delete(rootID);
      }
      if (kept.size > 0) result.kept = keptSessions(kept);
      return result;
    };
    const attachTails = new Map<string, Promise<void>>();
    const pendingSends = new Set<{ ref: SessionRef; controller: AbortController }>();
    /** The last attach or send of each workspace, by `runnerWorkspaceKey`. */
    const setAttachTail = (workspaceKey: string, tail: Promise<void>): void => {
      attachTails.set(workspaceKey, tail);
      void tail.then(() => {
        if (attachTails.get(workspaceKey) === tail) attachTails.delete(workspaceKey);
      });
    };
    const cancelPendingSends = (ref: SessionRef): void => {
      for (const pending of pendingSends)
        if (agentSessionRefsEqual(pending.ref, ref))
          pending.controller.abort(
            requester.operationError(
              ref,
              "send prepared input",
              "runtime_unavailable",
              "The conversation stopped or was released before this input was submitted. Review the retained draft and send it explicitly after reopening.",
            ),
          );
    };
    const readSessionSources = (
      workspace: RunnerWorkspaceRef,
      roots?: AgentSessionAuthorizedRoot[],
      shown?: ReadonlyMap<string, OpencodeShownSession>,
    ): Promise<OpencodeRuntimeSnapshotRead> => {
      // The sends that the caller shows as running now. A later send waits for this read.
      const awaiting = new Set(awaitingTurns.keys());
      const workspaceKey = runnerWorkspaceKey(workspace);
      // Snapshots and native changes share the same observation lane.
      const read = (attachTails.get(workspaceKey) ?? Promise.resolve()).then(() => {
        const reading = processing.then(() => restoreSources(workspace, roots, shown, awaiting));
        processing = reading.then(
          () => undefined,
          () => undefined,
        );
        return reading;
      });
      setAttachTail(
        workspaceKey,
        read.then(
          () => undefined,
          () => undefined,
        ),
      );
      return read;
    };
    let initialConnected = false;
    let readyResolve!: () => void;
    let readyReject!: (cause: unknown) => void;
    const ready = new Promise<void>((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });
    const seenEvents = new Set<string>();
    const sequence = new Map<string, number>();
    const handleEvent = async (event: V2Event) => {
      if (released || abort.signal.aborted) return;
      if (event.type === "server.connected") {
        if (initialConnected) {
          emit({ type: "observation_reset" });
          // The events between the two connections are lost, so no tree is current.
          observed.clear();
          const restored = await restoreSources();
          for (const restoredSource of restored.sources) {
            emit({ type: "session_source", source: restoredSource });
            const projector = projectors.get(restoredSource.externalSessionId)!;
            for (const projected of projector.snapshotEvents(restoredSource.externalSessionId))
              emit({
                type: "session_event",
                externalSessionId: restoredSource.externalSessionId,
                event: projected,
                provenance: "baseline",
              });
          }
          for (const failure of restored.failures) {
            const fault = {
              type: "session_fault" as const,
              externalSessionId: failure.externalSessionId,
              message: failure.message,
              statusUnavailable: true as const,
            };
            emit(
              failure.runtimeOperationFailure
                ? { ...fault, runtimeOperationFailure: failure.runtimeOperationFailure }
                : fault,
            );
          }
        }
        initialConnected = true;
        return;
      }
      const externalSessionId = eventSessionId(event);
      // A faulted conversation takes no event until a read, except its removal.
      if (externalSessionId && faulted.has(externalSessionId) && event.type !== "session.deleted")
        return;
      const parent =
        event.type === "session.created" && event.data.parentID
          ? controller.bindings.get(event.data.parentID)
          : undefined;
      if (externalSessionId && !controller.bindings.has(externalSessionId) && !parent) return;
      if ("durable" in event && externalSessionId) {
        const previous = sequence.get(event.durable.aggregateID);
        if (previous !== undefined && event.durable.seq <= previous) return;
        sequence.set(event.durable.aggregateID, event.durable.seq);
      } else {
        if (seenEvents.has(event.id)) return;
        seenEvents.add(event.id);
        // Match the native subscriber's capacity; transient events have no durable replay cursor.
        if (seenEvents.size > 4_096) seenEvents.delete(seenEvents.values().next().value!);
      }
      if (
        [
          "models.dev.refreshed",
          "model.updated",
          "provider.updated",
          "credential.updated",
          "credential.switched",
          "integration.updated",
          "agent.updated",
          "command.updated",
          "skill.updated",
          "config.updated",
          "plugin.updated",
        ].includes(event.type)
      ) {
        const changed = {
          type: "catalog_invalidated" as const,
        };
        emit(event.location ? { ...changed, workingDirectory: event.location.directory } : changed);
      }
      if (event.type === "tui.toast.show") {
        if (event.data.variant === "warning" || event.data.variant === "error")
          emit({ type: "runtime_notice", message: requester.redact(event.data.message) });
        return;
      }
      if (event.type === "plugin.updated") {
        let plugins: Awaited<ReturnType<typeof client.plugin.list>>;
        try {
          plugins = await requester.request(runtimeIdentity, "read plugin diagnostics", () =>
            client.plugin.list(
              event.location ? { location: { directory: event.location.directory } } : {},
            ),
          );
        } catch (cause) {
          if (!(cause instanceof OpenCodeOperationError)) throw cause;
          emit({ type: "runtime_notice", message: requester.redact(cause.message) });
          return;
        }
        for (const plugin of plugins.data)
          if (plugin.state.status === "failed")
            emit({
              type: "runtime_notice",
              message: `OpenCode plugin '${plugin.id}' failed: ${requester.redact(plugin.state.error)}`,
            });
        return;
      }
      // A cancelled Code Mode job sends no notice, only this update of the job.
      if (event.type === "experimental.job.updated") {
        const { info } = event.data;
        if (
          info.kind === "codemode" &&
          info.status === "cancelled" &&
          controller.bindings.has(info.sessionID) &&
          !faulted.has(info.sessionID)
        )
          background.jobCancelled(info.sessionID, info.id, iso(event.created));
        return;
      }
      if (!externalSessionId) return;
      if (parent) {
        const ref = { ...parent.ref, externalSessionId };
        const parentGeneration = controller.generation(parent.detail.id);
        const childGeneration = controller.generation(externalSessionId);
        const isCurrent = () =>
          controller.bindings.has(parent.detail.id) &&
          controller.generation(parent.detail.id) === parentGeneration &&
          controller.generation(externalSessionId) === childGeneration;
        // A stop during the attachment skips the child, so the next refresh reads it.
        const skipChild = () => readTreeAgain(parent.detail.id);
        try {
          const detail = await controller.readSession(ref, "verify the child conversation");
          if (!isCurrent()) return skipChild();
          if (detail.parentID !== parent.detail.id)
            throw requester.operationError(
              ref,
              "attach the child conversation",
              "identity_mismatch",
              "The native child parent changed.",
            );
          await requester.request(ref, "install child session controls", async () => {
            const hasParentOverrides = (parent.mcpOverrides?.length ?? 0) > 0;
            const protectedServers = mcpActivations.protectedServersForDirectory(
              ref.workingDirectory,
            );
            const mcpDenyRules =
              hasParentOverrides || protectedServers.length > 0
                ? computeOpenCodeSessionMcpDenyRules(protectedServers, parent.mcpOverrides)
                : [];
            await installOpenCodePolicy({
              client,
              detail,
              scope: parent.scope,
              policySessionId: controller.policySessionId(parent.detail),
              resolveWorkflowRolePolicy: options.resolveWorkflowRolePolicy,
              mcpDenyRules,
            });
          });
          if (!isCurrent()) return skipChild();
          const childSource = await source(
            controller.admit(ref, parent.scope, detail, true, parent.mcpOverrides),
            parent.detail.id,
          );
          if (!isCurrent()) return skipChild();
          observed.add(externalSessionId);
          emit({ type: "session_source", source: childSource });
        } catch (cause) {
          if (!isCurrent()) return skipChild();
          controller.bindings.delete(externalSessionId);
          projectors.delete(externalSessionId);
          nativeRunning.delete(externalSessionId);
          failSession(parent.detail.id, cause);
          return;
        }
      }
      const binding = controller.bindings.get(externalSessionId);
      if (!binding) return;
      // The envelope location belongs to the publisher. Background jobs can retain another
      // directory, so only native session location payloads can change the verified identity.
      if (
        (event.type === "session.created" || event.type === "session.moved") &&
        event.data.location.directory !== binding.ref.workingDirectory
      )
        throw requester.operationError(
          binding.ref,
          "apply a native event",
          "identity_mismatch",
          "The native conversation location does not match the verified conversation.",
        );
      if (options.logEvent) options.logEvent({ externalSessionId, relevant: true, event });
      if (event.type === OPENCODE_GOAL_CHANGED_EVENT) {
        emit({
          type: "goal_updated",
          externalSessionId,
          goal: readOpenCodeGoalChange(event),
        });
        return;
      }
      const base = {
        externalSessionId,
        timestamp: iso("created" in event ? event.created : Date.now()),
      };
      if (event.type === "session.deleted") {
        // OpenCode removes the child sessions with the session and cancels their jobs. A loss on
        // the session covers only work of that removed tree, so the ancestors drop it too.
        const reportRemoval = background.removeSession(externalSessionId, base.timestamp);
        controller.bindings.delete(externalSessionId);
        void mcpActivations.releaseSessions([externalSessionId]).catch((cause) => {
          console.warn(
            `[opencode-mcp] Failed to release MCP activations for deleted session '${externalSessionId}':`,
            cause,
          );
        });
        cancelRateRead(externalSessionId);
        observed.delete(externalSessionId);
        failedReplies.delete(externalSessionId);
        projectors.delete(externalSessionId);
        faulted.delete(externalSessionId);
        awaitingTurns.delete(externalSessionId);
        nativeRunning.delete(externalSessionId);
        sequence.delete(externalSessionId);
        emit({ type: "session_removed", externalSessionId });
        reportRemoval();
        return;
      }
      if (event.type === "permission.asked") {
        if (event.data.source?.type === "tool")
          projectors.get(externalSessionId)?.recordApprovalAsk(event.data.id, event.data.source.id);
        let projectDirectory: string;
        try {
          projectDirectory = await requester.request(
            binding.ref,
            "read approval location",
            async () => {
              const location = await client.location.get({
                location: { directory: binding.ref.workingDirectory },
              });
              return location.project.directory;
            },
          );
        } catch (cause) {
          failSession(externalSessionId, cause);
          return;
        }
        emit({
          type: "session_event",
          externalSessionId,
          event: {
            ...base,
            type: "approval_required",
            ...projectApproval(event.data, projectDirectory),
          },
        });
        return;
      }
      if (event.type === "form.created") {
        emit({
          type: "session_event",
          externalSessionId,
          event: { ...base, type: "question_required", ...projectQuestion(event.data.form) },
        });
        return;
      }
      if (event.type === "form.replied" || event.type === "form.cancelled") {
        emit({
          type: "session_event",
          externalSessionId,
          event: { ...base, type: "question_resolved", requestId: event.data.id },
        });
        return;
      }
      const projector = projectors.get(externalSessionId)!;
      let inputSettled = false;
      if (event.type === "session.inbox.delivered" || event.type === "session.inbox.cancelled")
        for (const turn of awaitingTurns.get(externalSessionId) ?? []) {
          if (turn.inboxId === event.data.inboxID) inputSettled = settleTurn(turn) || inputSettled;
          // Native inbox events can arrive before the HTTP acceptance receipt.
          else if (turn.submitted && !turn.customCommand && turn.inboxId === undefined)
            turn.consumedInboxIds.add(event.data.inboxID);
        }
      if (event.type === "session.revert.staged") binding.detail.revert = event.data.revert;
      if (event.type === "session.revert.cleared" || event.type === "session.revert.committed")
        delete binding.detail.revert;
      if (event.type === "session.model.selected") binding.detail.model = event.data.model;
      if (event.type === "session.agent.selected") binding.detail.agent = event.data.agent;
      if (event.type === "session.renamed") binding.detail.title = event.data.title;
      for (let projected of projector.apply(event, !nativeRunning.has(externalSessionId))) {
        // A live inbox event can start the turn before the prompt receipt arrives.
        if (projected.type === "user_message") {
          const model = selectedModel(binding.detail);
          if (model) projected.model = model;
        }
        if (projected.type === "session_status" && projected.status.type !== "idle") {
          nativeRunning.add(externalSessionId);
          background.replyStarted(externalSessionId);
          for (const turn of awaitingTurns.get(externalSessionId) ?? [])
            if (turn.submitted && turn.customCommand) settleTurn(turn);
          if (background.hasWork(externalSessionId))
            projected = { ...projected, foregroundTurnActive: true };
        }
        if (
          projected.type === "session_idle" ||
          (projected.type === "session_status" && projected.status.type === "idle")
        ) {
          nativeRunning.delete(externalSessionId);
          const terminalExecution =
            event.type === "session.execution.succeeded" ||
            event.type === "session.execution.failed" ||
            event.type === "session.execution.interrupted";
          if (terminalExecution)
            for (const turn of awaitingTurns.get(externalSessionId) ?? [])
              if (turn.submitted && turn.customCommand) settleTurn(turn);
          if (awaitingTurns.has(externalSessionId)) continue;
          if (background.hasWork(externalSessionId)) {
            emit({
              type: "session_event",
              externalSessionId,
              event: background.replyEnd(projected, event.id),
            });
            continue;
          }
        }
        if (projected.type === "session_error" || projected.type === "session_finished") {
          awaitingTurns.delete(externalSessionId);
          nativeRunning.delete(externalSessionId);
        }
        emit({ type: "session_event", externalSessionId, event: projected });
      }
      if (inputSettled && !nativeRunning.has(externalSessionId)) reportActivity(binding.ref);
      if (
        event.type === "session.execution.succeeded" ||
        event.type === "session.execution.failed" ||
        event.type === "session.execution.interrupted"
      )
        background.executionEnded(externalSessionId);
      try {
        const parentID = binding.detail.parentID;
        if (parentID) {
          if (event.type === "session.execution.started")
            background.childExecutionStarted(
              externalSessionId,
              parentID,
              event.id,
              { agent: binding.detail.agent ?? "subagent", title: binding.detail.title },
              base.timestamp,
            );
          if (event.type === "session.step.started") background.childStepStarted(externalSessionId);
          if (event.type === "session.execution.succeeded")
            background.childExecutionEnded(
              externalSessionId,
              parentID,
              "succeeded",
              base.timestamp,
            );
          if (event.type === "session.execution.failed")
            background.childExecutionEnded(externalSessionId, parentID, "failed", base.timestamp);
          if (event.type === "session.execution.interrupted")
            background.childExecutionEnded(
              externalSessionId,
              parentID,
              event.data.reason === "shutdown" ? "shutdown" : "interrupted",
              base.timestamp,
            );
        }
        // Only a call whose result says that its job still runs, or a media call, which always
        // starts a job, can start a background task.
        if (
          event.type === "session.tool.success" &&
          (event.data.metadata?.status === "running" || event.data.metadata?.jobID !== undefined)
        ) {
          const message = projector.messages.get(event.data.assistantMessageID);
          const part =
            message?.type === "assistant"
              ? message.content.find((item) => item.type === "tool" && item.id === event.data.id)
              : undefined;
          if (part?.type === "tool")
            background.startCall(
              externalSessionId,
              binding.ref.workingDirectory,
              part,
              base.timestamp,
            );
        }
        if (event.type === "session.inbox.enqueued") {
          const item = projector.inbox.get(event.data.inboxID);
          if (item) background.notice(externalSessionId, item, base.timestamp);
        }
        if (event.type === "session.inbox.delivered" || event.type === "session.inbox.cancelled")
          background.settle(
            externalSessionId,
            event.data.inboxID,
            event.type === "session.inbox.delivered",
            base.timestamp,
          );
      } catch (cause) {
        const lost = requester.redactError(cause);
        readTreeAgain(externalSessionId);
        background.lose(externalSessionId, lost);
        emit({
          type: "session_fault",
          externalSessionId,
          message: lost.message,
          statusUnavailable: true,
          backgroundTrackingLost: true,
        });
      }
      if (
        event.type === "session.step.ended" ||
        event.type === "session.step.failed" ||
        event.type === "session.compaction.ended" ||
        event.type === "session.revert.staged" ||
        event.type === "session.revert.cleared" ||
        event.type === "session.revert.committed"
      )
        emit({
          type: "context_updated",
          externalSessionId,
          contextUsage: projectContextUsage(
            [...projector.messages.values()],
            binding.detail.revert?.messageID,
          ),
        });
    };
    const stream = (async () => {
      try {
        for await (const event of client.event.subscribe({ signal: abort.signal })) {
          if (event.type === "mcp.status.changed") {
            mcpBridge.statusChanged();
            mcpActivations.statusChanged();
          }
          if (event.type === "location.shutdown" && event.location) {
            mcpBridge.locationShutdown(event.location.directory);
            mcpActivations.locationShutdown(event.location.directory);
          }
          if (event.type === "model.updated" && event.location)
            generationModels.modelsChanged(event.location.directory);
          if (event.type === "plugin.updated" && event.location)
            catalogReadiness.pluginsChanged(event.location.directory);
          if (event.type === "server.connected" && !initialConnected) readyResolve();
          processing = processing
            .then(() => handleEvent(event))
            .catch((cause: unknown) => {
              const sessionID = eventSessionId(event);
              if (sessionID !== undefined && controller.bindings.has(sessionID)) {
                faultSession(sessionID, cause);
                return;
              }
              fail(cause);
              abort.abort();
            });
        }
        if (!abort.signal.aborted) throw new Error("The native event stream ended.");
      } catch (cause) {
        readyReject(cause);
        if (abort.signal.aborted) return;
        fail(cause);
        // The abort ends waits for the MCP bridge, generation models, and catalogs.
        abort.abort();
      }
    })();
    const rejectOnAbort = () =>
      readyReject(
        requester.operationError(
          runtimeIdentity,
          "observe native events",
          "runtime_unavailable",
          "The owned connection closed before subscription was ready.",
        ),
      );
    abort.signal.addEventListener("abort", rejectOnAbort, { once: true });
    try {
      await ready;
    } catch (cause) {
      released = true;
      abort.abort();
      await stream;
      input.signal?.removeEventListener("abort", abortFromHost);
      throw cause;
    }
    /**
     * Runs a control that admits a new answer for the conversation. An event can be newer than that
     * answer, so the next refresh reads the tree when the fields that events change differ.
     */
    const readForControl = async <Summary>(
      { externalSessionId }: SessionRef,
      control: () => Promise<Summary>,
    ): Promise<Summary> => {
      const before = controller.bindings.get(externalSessionId)?.detail;
      const summary = await control();
      const after = controller.bindings.get(externalSessionId)?.detail;
      if (before && after && !isDeepStrictEqual(eventFields(before), eventFields(after)))
        readTreeAgain(externalSessionId);
      return summary;
    };
    const connection: OpencodeSessionRuntimeConnection = {
      generateText: controller.generateText.bind(controller),
      generateJson: controller.generateJson.bind(controller),
      agentAssets: createOpenCodeAgentAssets(requester, abort.signal),
      startSession: async (ref) => {
        const summary = await controller.startSession(ref);
        admittedRoots.set(summary.externalSessionId, {
          ...ref,
          externalSessionId: summary.externalSessionId,
        });
        return summary;
      },
      resumeSession: async (ref) => {
        const summary = await readForControl(ref, () => controller.resumeSession(ref));
        admittedRoots.set(summary.externalSessionId, ref);
        if (summary.status === "running") nativeRunning.add(summary.externalSessionId);
        else nativeRunning.delete(summary.externalSessionId);
        return awaitingTurns.has(summary.externalSessionId)
          ? { ...summary, status: "running" }
          : summary;
      },
      continueInterruptedTurn: async (ref) => {
        const summary = await readForControl(ref, () => controller.continueInterruptedTurn(ref));
        // A continuation after a host restart attaches the conversation, as a resume does. Native
        // events then report its activity.
        admittedRoots.set(summary.externalSessionId, ref);
        return summary;
      },
      forkSession: async (ref) => {
        const summary = await controller.forkSession(ref);
        admittedRoots.set(summary.externalSessionId, {
          ...ref,
          externalSessionId: summary.externalSessionId,
        });
        return summary;
      },
      sendUserMessage: (messageInput, options) => {
        const working =
          nativeRunning.has(messageInput.externalSessionId) ||
          awaitingTurns.has(messageInput.externalSessionId);
        if (working && messageInput.delivery === "new_turn")
          return Promise.reject(new AgentSessionTurnActiveError(messageInput.externalSessionId));
        const binding = controller.bindings.get(messageInput.externalSessionId);
        const turn: AwaitingTurn = {
          ref: messageInput,
          submitted: false,
          customCommand: messageInput.parts.some(
            (part) =>
              part.kind === "slash_command" && !isManualSessionCompactionSlashCommand(part.command),
          ),
          consumedInboxIds: new Set(),
        };
        const assertCommandIdle = () => {
          if (
            nativeRunning.has(messageInput.externalSessionId) ||
            [...(awaitingTurns.get(messageInput.externalSessionId) ?? [])].some(
              (pending) => pending !== turn,
            )
          )
            throw requester.operationError(
              messageInput,
              "send a custom slash command",
              "unsupported_operation",
              "Custom slash commands cannot run while execution or input preparation is active. OpenCode returns no input ID for these commands.",
              "Wait until this conversation is idle, then send the command again.",
            );
        };
        if (binding && agentSessionRefsEqual(binding.ref, messageInput)) {
          if (turn.customCommand)
            try {
              assertCommandIdle();
            } catch (cause) {
              if (cause instanceof Error)
                return Promise.reject(new AgentSessionMessageRefusedError(cause));
              return Promise.reject(cause);
            }
          const turns =
            awaitingTurns.get(messageInput.externalSessionId) ?? new Set<AwaitingTurn>();
          turns.add(turn);
          awaitingTurns.set(messageInput.externalSessionId, turns);
          reportActivity(messageInput);
        }
        const settleInput = () => {
          if (settleTurn(turn)) reportActivity(messageInput);
        };
        const pending = { ref: messageInput, controller: new AbortController() };
        pendingSends.add(pending);
        const signal = pending.controller.signal;
        let rejectAborted!: () => void;
        const aborted = new Promise<never>((_resolve, reject) => {
          rejectAborted = () => reject(signal.reason);
        });
        const abort = () => rejectAborted();
        signal.addEventListener("abort", abort, { once: true });
        const clearPending = (): void => {
          signal.removeEventListener("abort", abort);
          pendingSends.delete(pending);
        };
        let markSent!: () => void;
        const sent = new Promise<void>((resolve) => {
          markSent = resolve;
        });
        const workspaceKey = runnerWorkspaceKey(messageInput);
        const sending = (attachTails.get(workspaceKey) ?? Promise.resolve()).then(() => {
          signal.throwIfAborted();
          const sessionID = messageInput.externalSessionId;
          // An input to an idle session joins a waiting steer, such as a kept task result.
          const joinWaitingSteer =
            !nativeRunning.has(sessionID) &&
            [...(awaitingTurns.get(sessionID) ?? [])].every((pending) => pending === turn) &&
            [...(projectors.get(sessionID)?.inbox.values() ?? [])].some(
              (item) => item.type === "synthetic" && item.delivery === "steer",
            );
          return controller.sendUserMessage(messageInput, {
            signal,
            assertCommandIdle,
            joinWaitingSteer,
            onSent: () => {
              turn.submitted = true;
              clearPending();
              markSent();
              options?.onSent?.();
            },
          });
        });
        setAttachTail(
          workspaceKey,
          Promise.race([
            sent,
            sending.then(
              () => undefined,
              () => undefined,
            ),
          ]),
        );
        return Promise.race([sending, aborted])
          .then((sentReceipt) => {
            // Nothing runs ahead of a message that an idle session takes, so it shows as read.
            const receipt =
              !working && sentReceipt.type === "user_message" && sentReceipt.state === "queued"
                ? { ...sentReceipt, state: "read" as const }
                : sentReceipt;
            const accepted = processing.then(() => {
              const inputId = receipt.type === "user_message" ? receipt.messageId : receipt.inputId;
              if (inputId !== undefined) {
                turn.inboxId = inputId;
                if (
                  turn.consumedInboxIds.has(inputId) ||
                  projectors.get(messageInput.externalSessionId)?.messages.has(inputId)
                )
                  settleInput();
                turn.consumedInboxIds.clear();
              }
              return receipt;
            });
            processing = accepted.then(
              () => undefined,
              () => undefined,
            );
            return accepted;
          })
          .catch((cause: unknown) => {
            if (!(cause instanceof AgentSessionMessageAcceptanceUnknownError)) {
              settleInput();
              throw cause;
            }
            // The event stream can show the input before the send fails without an answer.
            // That event proves that OpenCode took the input, so the send reports it as accepted.
            const unknownResult = cause;
            const recovered = processing.then(() => {
              const shown = projectors
                .get(messageInput.externalSessionId)
                ?.acceptedUserMessage(messageInput.externalSessionId, unknownResult.messageId);
              if (!shown) {
                settleInput();
                throw unknownResult;
              }
              turn.inboxId = unknownResult.messageId;
              if (shown.state === "read") settleInput();
              turn.consumedInboxIds.clear();
              if (messageInput.submissionId) shown.submissionId = messageInput.submissionId;
              return shown;
            });
            processing = recovered.then(
              () => undefined,
              () => undefined,
            );
            return recovered;
          })
          .finally(clearPending);
      },
      controlGoal: async (goalInput, goalOptions) => {
        if (!goals.available)
          throw new AgentSessionMessageRefusedError(
            requester.operationError(
              goalInput,
              "use goals",
              "unsupported_operation",
              goals.reason,
              OPENCODE_RUNTIME_DESCRIPTOR.updateAction,
            ),
          );
        const sessionID = goalInput.externalSessionId;
        const working = nativeRunning.has(sessionID) || awaitingTurns.has(sessionID);
        // A new or resumed goal starts work. The session shows it as running until native
        // execution events confirm or end it. Pause and clear start no work.
        const binding = controller.bindings.get(sessionID);
        const turn: AwaitingTurn | undefined =
          goalCommandStartsWork(goalInput.command) &&
          binding &&
          agentSessionRefsEqual(binding.ref, goalInput)
            ? { ref: goalInput, submitted: false, customCommand: true, consumedInboxIds: new Set() }
            : undefined;
        if (turn) {
          const turns = awaitingTurns.get(sessionID) ?? new Set<AwaitingTurn>();
          turns.add(turn);
          awaitingTurns.set(sessionID, turns);
          reportActivity(goalInput);
        }
        try {
          await (attachTails.get(runnerWorkspaceKey(goalInput)) ?? Promise.resolve());
          await controller.controlGoal(goalInput, {
            delivery: working ? "steer" : "queue",
            onSent: () => {
              if (turn) turn.submitted = true;
              goalOptions?.onSent?.();
            },
          });
        } catch (cause) {
          if (turn && settleTurn(turn)) reportActivity(goalInput);
          throw cause;
        }
      },
      updateSessionModel: controller.updateSessionModel.bind(controller),
      updateSessionTitle: controller.updateSessionTitle.bind(controller),
      stopSession: async (ref) => {
        const turns = [...(awaitingTurns.get(ref.externalSessionId) ?? [])].filter((turn) =>
          agentSessionRefsEqual(turn.ref, ref),
        );
        cancelPendingSends(ref);
        await background.stopTree(ref, async () => {
          // The end event of the stopped reply can arrive before the interrupt answer.
          const end = background.watchExecutionEnd(ref.externalSessionId);
          let interrupted: boolean;
          try {
            interrupted = await controller.stopSession(ref);
          } catch (cause) {
            end.stop();
            throw cause;
          }
          let stopped = false;
          for (const turn of turns) stopped = settleTurn(turn) || stopped;
          if (stopped) {
            nativeRunning.delete(ref.externalSessionId);
            reportActivity(ref);
          }
          await background.waitForInterruptedExecution(ref, end, interrupted);
        });
      },
      stopBackgroundTask: async ({ taskId, ...ref }) => {
        const binding = controller.bindings.get(ref.externalSessionId);
        if (!binding || !agentSessionRefsEqual(binding.ref, ref)) return;
        await background.stopTask(ref, taskId);
      },
      releaseSession: async (ref) => {
        // The released bindings no longer name their parent, so read the ancestors first.
        const ancestors = background.chain(ref.externalSessionId).slice(1);
        const releasedRefs = await controller.releaseSession(ref);
        // OpenCode still has the released child, so the next refresh reads its tree.
        for (const ancestor of ancestors) observed.delete(ancestor);
        const boundAncestors = ancestors.filter((sessionID) => controller.bindings.has(sessionID));
        // The ancestors cannot confirm the end of the unresolved work of the released tree.
        background.release(
          releasedRefs.map((releasedRef) => releasedRef.externalSessionId),
          boundAncestors,
        );
        for (const releasedRef of releasedRefs) {
          cancelPendingSends(releasedRef);
          cancelRateRead(releasedRef.externalSessionId);
          observed.delete(releasedRef.externalSessionId);
          failedReplies.delete(releasedRef.externalSessionId);
          projectors.delete(releasedRef.externalSessionId);
          awaitingTurns.delete(releasedRef.externalSessionId);
          nativeRunning.delete(releasedRef.externalSessionId);
          sequence.delete(releasedRef.externalSessionId);
          admittedRoots.delete(releasedRef.externalSessionId);
          const releasedWorkspaceKey = runnerWorkspaceKey(releasedRef);
          const roots = authorizedByWorkspace.get(releasedWorkspaceKey);
          if (roots)
            authorizedByWorkspace.set(
              releasedWorkspaceKey,
              roots.filter((root) => root.externalSessionId !== releasedRef.externalSessionId),
            );
        }
        await mcpActivations.releaseSessions(
          releasedRefs.map((releasedRef) => releasedRef.externalSessionId),
        );
      },
      readSessionSources,
      loadContextUsage: (ref) =>
        requester.request(ref, "read context usage", async () => {
          const detail = await controller.readSession(ref, "read context usage");
          return projectContextUsage(
            await readMessages(client, detail.id),
            detail.revert?.messageID,
          );
        }),
      replyApproval: async (requestInput) => {
        await controller.readSession(requestInput.ref, "answer approval");
        await requester.request(requestInput.ref, "answer approval", async () => {
          const reply: OpenCodeRequestDraft<Parameters<OpenCodeClient["permission"]["reply"]>[0]> =
            {
              sessionID: requestInput.ref.externalSessionId,
              requestID: requestInput.nativeRequestId,
              decision: permissionDecision(requestInput.outcome),
            };
          if (requestInput.message) reply.message = requestInput.message;
          if (requestInput.denialSource === "read_only_role")
            projectors
              .get(requestInput.ref.externalSessionId)
              ?.recordRoleReject(requestInput.nativeRequestId);
          requestInput.onIssued?.();
          await client.permission.reply(reply).catch((cause: unknown) => {
            failedReplies.add(requestInput.ref.externalSessionId);
            throw cause;
          });
        });
      },
      replyQuestion: async (requestInput) => {
        await controller.readSession(requestInput.ref, "answer the form");
        await requester.request(requestInput.ref, "answer the form", async () => {
          const form = await client.session.form.get({
            sessionID: requestInput.ref.externalSessionId,
            formID: requestInput.nativeRequestId,
          });
          if (
            form.sessionID !== requestInput.ref.externalSessionId ||
            form.id !== requestInput.nativeRequestId
          )
            throw requester.operationError(
              requestInput.ref,
              "answer the form",
              "identity_mismatch",
              "The native form does not match this pending request.",
            );
          await replyForm(client, form, requestInput.answers);
        });
      },
    };
    const sessionImport: RuntimeSessionImportPort = {
      async *scanSessions({ runnerId, workspaceId, signal }) {
        const identity = { runnerId, workspaceId };
        await requester.request(identity, "list native conversations", () =>
          requester.readMigration(identity, "list native conversations"),
        );
        let cursor: string | undefined;
        const cursors = new Set<string>();
        do {
          const page = await requester.request(identity, "list native conversations", () =>
            client.session.list(
              { parentID: null, limit: 100, ...(cursor ? { cursor } : { order: "desc" }) },
              { signal },
            ),
          );
          yield page.data.filter((detail) => !detail.parentID).map(sessionImportMetadata);
          cursor = page.cursor.next ?? undefined;
          if (cursor && cursors.has(cursor)) throw new Error("OpenCode repeated an import cursor.");
          if (cursor) cursors.add(cursor);
        } while (cursor && !signal.aborted);
      },
      inspectSession: async (ref) => {
        const detail = await controller.readNativeSession(ref, "inspect the native conversation");
        if (detail.parentID)
          throw requester.operationError(
            ref,
            "import the conversation",
            "unsupported_operation",
            "Import the root conversation instead of a delegated child.",
          );
        const model = selectedModel(detail);
        return {
          metadata: sessionImportMetadata(detail),
          selectedModel: model ? { ...model, runtimeKind: "opencode" } : null,
          attach: async () => {
            await controller.bind({
              ...ref,
              runtimeKind: "opencode",
              runtimePolicy: { kind: "opencode" },
            });
            admittedRoots.set(ref.externalSessionId, ref);
          },
        };
      },
    };
    return {
      connection,
      queries: {
        loadRuntimeCatalog: (target) =>
          readCatalog(requester, target.workingDirectory, catalogReadiness.awaitPlugins(target)),
        searchFiles: (target) => controller.searchFiles(target),
        loadSessionHistory: (target) => controller.loadSessionHistory(target),
        loadSessionTodos: (target) => controller.loadSessionTodos(target),
        resolveSessionParent: (target) => controller.resolveSessionParent(target),
        loadSessionDiff: (target) => controller.loadSessionDiff(target),
        loadFileStatus: (target) => controller.loadFileStatus(target),
        loadSessionMcpServers: (target) => controller.loadSessionMcpServers(target),
      },
      sessionImport,
      async startForwarding(target) {
        if (released || listener)
          throw new Error("OpenCode live forwarding is unavailable or already started.");
        listener = target;
        for (const signal of pending.splice(0)) emit(signal);
        await delivery;
        if (failure) throw failure;
      },
      async release() {
        if (released) return;
        released = true;
        for (const pending of pendingSends)
          pending.controller.abort(
            new Error(
              "The OpenCode runtime was released before this input was submitted. Reopen the conversation and review the retained draft.",
            ),
          );
        pendingSends.clear();
        attachTails.clear();
        background.close(new Error("The OpenCode runtime was released."));
        controller.close();
        abort.abort();
        rateReads.clear();
        input.signal?.removeEventListener("abort", abortFromHost);
        await stream;
        // A fault listener can release this runtime. Waiting for that delivery would wait on itself.
        await processing.catch(() => undefined);
        controller.bindings.clear();
        projectors.clear();
        seenEvents.clear();
        sequence.clear();
        mcpBridge.close();
        mcpActivations.close();
        admittedRoots.clear();
        observed.clear();
        failedReplies.clear();
        authorizedByWorkspace.clear();
      },
    };
  };
