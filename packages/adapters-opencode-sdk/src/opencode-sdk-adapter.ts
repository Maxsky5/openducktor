import { readMessages } from "./opencode-message-projection";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  ClientError,
  isCommandNotFoundError,
  type OpenCodeClient,
  type SessionInfo,
  type ModelRef,
  type SessionInboxInfo,
  type SessionMessageInfo,
} from "@opencode/client";
import {
  OPENCODE_RUNTIME_DESCRIPTOR,
  agentJsonSchemaInstructions,
  isManualSessionCompactionSlashCommand,
  readAgentJsonAnswer,
  type RuntimeSessionScope,
  type AgentSessionControlUpdateTitleInput,
  type AgentJsonGenerationInput,
  type AgentTextGenerationInput,
  type SessionLiveMcpServersResponse,
  type SessionMcpNotice,
} from "@openducktor/contracts";
import {
  AgentSessionMessageAcceptanceUnknownError,
  AgentSessionMessageRefusedError,
  agentSessionRefsEqual,
  agentSessionScopesEqual,
  assertAgentRuntimePolicyBinding,
  assertAgentWorkStartCurrent,
  detectAgentFileReferenceKind,
  interruptedTurnResumeError,
  type AgentWorkStartOptions,
  type StartAgentSessionInput,
  type ResumeAgentSessionInput,
  type ForkAgentSessionInput,
  type SendAgentUserMessageInput,
  type AcceptedAgentInput,
  type UpdateAgentSessionModelInput,
  type SessionRef,
  type AgentSessionSummary,
  type LoadAgentSessionHistoryInput,
  type LoadAgentSessionTodosInput,
  type LoadAgentRuntimeCatalogInput,
  type SearchAgentFilesInput,
  type LoadAgentSessionDiffInput,
  type LoadAgentFileStatusInput,
  type AgentSessionTitleUpdateResult,
  type AgentSessionHistoryMessage,
  type ContinueInterruptedAgentTurnInput,
  type AgentModelSelection,
  type AgentSessionGoalCommand,
} from "@openducktor/core";
import {
  createOpenCodeClient,
  createOpenCodeRequester,
  type OpenCodeRequestDraft,
  type OpenCodeRequester,
  type OperationIdentity,
} from "./opencode-client";
import {
  compilePermissionRule,
  compileCreationSettings,
  forkNativePermissions,
  installOpenCodePolicy,
  installOpenCodeRootPolicy,
  putOpenCodeInstructions,
} from "./opencode-permissions";
import {
  type PreparedOpenCodeSessionMcp,
  readOpenCodeLiveMcpServers,
  withPreparedOpenCodeSessionMcp,
  type OpenCodeSessionMcpContext,
} from "./opencode-session-mcp";
import { resolveOpencodeSessionPolicy } from "./opencode-session-policy";
import { buildOpenCodePromptText } from "./opencode-user-message-encoding";
import { OPENCODE_GOAL_PLUGIN_OFF_MESSAGE, openCodeGoalCommandText } from "./opencode-goals";
import { iso, selectedModel, projectInboxUser } from "./opencode-message-projection";
import { readOpenCodeLatestTurn } from "./opencode-interrupted-turn";
import {
  readReplyForkBoundary,
  requireIdleFork,
  checkReplyForkBoundary,
} from "./opencode-reply-fork";
import {
  readOpenCodeRateEvidence,
  type OpenCodeTurnRateEvidence,
} from "./opencode-turn-generation-rate";
import { readOpenCodeTranscript } from "./opencode-session-transcript";
import { readCatalog } from "./opencode-catalog";
import { createOpenCodeMessageId } from "./opencode-message-id";

import type {
  OpenCodeRuntimeConnection,
  OpencodeSdkAdapterOptions,
  ReadOpencodeDirectory,
} from "./types";

export type OpenCodeSessionBinding = {
  ref: SessionRef;
  scope: RuntimeSessionScope;
  detail: SessionInfo;
  prepared: boolean;
  mcpOverrides?: ReadonlyArray<{ readonly name: string; readonly enabled: boolean }>;
};
export type OpenCodeControlHooks = {
  readDirectory: ReadOpencodeDirectory;
  ensureMcp: (ref: {
    runnerId: string;
    workspaceId: string;
    workingDirectory: string;
    sessionScope?: RuntimeSessionScope | undefined;
  }) => Promise<void>;
  /** Installs the bridge again after OpenCode shut down the services of its directory. */
  restoreMcp: (ref: {
    runnerId: string;
    workspaceId: string;
    workingDirectory: string;
    sessionScope?: RuntimeSessionScope | undefined;
  }) => Promise<void>;
  /** Connects opted-in `disabled: true` MCP servers for a session folder. */
  activateMcp?: (input: {
    readonly sessionId: string;
    readonly directory: string;
    readonly servers: ReadonlyArray<string>;
    readonly onRuntimeFailure: "fail" | "notice";
    readonly identity: OperationIdentity;
  }) => Promise<SessionMcpNotice[]>;
  /** Re-connects opted-in MCP servers for a session after a folder shutdown. */
  restoreMcpActivations?: (sessionId: string, identity: OperationIdentity) => Promise<void>;
  /** Releases opted-in MCP activations for sessions that failed setup. */
  releaseMcpActivations?: (sessionIds: ReadonlyArray<string>) => Promise<void>;
  /** Lists globally disabled MCP servers currently activated (or stuck connected) in `directory`. */
  protectedMcpServersForDirectory?: (directory: string) => ReadonlyArray<string>;
  /** Waits until the location of `generate.*` has loaded `model`. */
  awaitGenerationModel: (
    identity: OperationIdentity,
    model: ModelRef,
    signal: AbortSignal,
  ) => Promise<void>;
  admitted: (binding: OpenCodeSessionBinding) => void;
  /** Projects the history with the result notices that still wait in the inbox. */
  projectHistory: (
    sessionID: string,
    messages: SessionMessageInfo[],
    inbox: SessionInboxInfo[],
    rateEvidence: OpenCodeTurnRateEvidence,
  ) => AgentSessionHistoryMessage[];
};

const nativeModelSelection = (model: AgentModelSelection): ModelRef => {
  if (model.speed !== undefined)
    throw new Error(`OpenCode does not support speed '${model.speed}'. Select standard speed.`);
  const native: ModelRef = { providerID: model.providerId, id: model.modelId };
  if (model.variant) native.variant = model.variant;
  return native;
};

const newSessionIdSchema = z.object({ id: z.string().startsWith("ses") });

/** One native goal action. The host checks the command before it reaches the adapter. */
export type OpenCodeGoalControlInput = Omit<
  SendAgentUserMessageInput,
  "parts" | "delivery" | "resolvedQuestionRequestIds" | "submissionId"
> & { command: AgentSessionGoalCommand };

const goalOperation = (command: AgentSessionGoalCommand): string => `${command.kind} the goal`;

/** One controller for an owned authenticated V2 runtime. */
export class OpencodeSdkAdapter {
  readonly requester: OpenCodeRequester;
  readonly client: OpenCodeClient;
  private readonly generations = new Map<string, number>();
  private closed = false;
  private readonly abort = new AbortController();
  readonly bindings = new Map<string, OpenCodeSessionBinding>();
  constructor(
    readonly connection: OpenCodeRuntimeConnection,
    readonly options: OpencodeSdkAdapterOptions,
    readonly hooks: OpenCodeControlHooks,
  ) {
    this.requester = createOpenCodeRequester(
      (options.createClient ?? createOpenCodeClient)(connection, this.abort.signal),
      connection.redact,
    );
    this.client = this.requester.client;
  }

  private request<A>(
    identity: OperationIdentity,
    operation: string,
    run: () => Promise<A>,
  ): Promise<A> {
    return this.requester.request(identity, operation, run);
  }

  generation(sessionID: string) {
    return this.generations.get(sessionID) ?? 0;
  }
  /** Writes the instructions of a root conversation before new work. A subagent has its own. */
  private async putRootInstructions(
    input: OperationIdentity & {
      sessionScope: RuntimeSessionScope;
      systemPrompt?: string | undefined;
    },
    binding: OpenCodeSessionBinding,
  ): Promise<void> {
    if (binding.detail.parentID) return;
    await putOpenCodeInstructions({
      client: this.client,
      identity: input,
      sessionID: binding.detail.id,
      scope: input.sessionScope,
      systemPrompt: input.systemPrompt,
    });
  }

  private assertCurrent(ref: SessionRef & AgentWorkStartOptions, generation: number) {
    assertAgentWorkStartCurrent(ref);
    if (this.closed || this.generation(ref.externalSessionId) !== generation)
      throw this.requester.operationError(
        ref,
        "submit prepared input",
        "runtime_unavailable",
        "The conversation stopped or was released while input was prepared. The prepared input was not submitted.",
        "Review the retained draft, reopen the intended conversation, and send it explicitly.",
      );
  }
  close() {
    this.closed = true;
    this.abort.abort();
    this.bindings.clear();
  }

  getRuntimeDefinition() {
    return OPENCODE_RUNTIME_DESCRIPTOR;
  }

  /** Query and import inspection callers hold the host guard. Control and live reads use readSession. */
  async readNativeSession(input: SessionRef, operation: string): Promise<SessionInfo> {
    if (input.runtimeKind !== "opencode")
      throw this.requester.operationError(
        input,
        operation,
        "identity_mismatch",
        "The selected conversation uses a different runtime.",
      );
    return this.request(input, operation, async () => {
      await this.requester.readMigration(input, operation);
      return this.requester.verifySession(
        await this.client.session.get({ sessionID: input.externalSessionId }),
        input,
      );
    });
  }

  async readSession(input: SessionRef, operation: string): Promise<SessionInfo> {
    return this.request(input, operation, async () => {
      const detail = await this.hooks.readDirectory(input.workingDirectory, async () =>
        this.readNativeSession(input, operation),
      );
      if (!detail) throw this.missingDirectory(input, operation);
      return detail;
    });
  }

  private missingDirectory(input: SessionRef, operation: string) {
    return this.requester.operationError(
      input,
      operation,
      "runtime_unavailable",
      "The linked working directory is unavailable.",
      "Restore the linked worktree or directory, then retry. The saved link is unchanged.",
    );
  }

  /** Fails as `readSession` does when the linked directory is missing or its check fails. */
  requireDirectory(
    input: SessionRef,
    operation: string,
    directoryExists: (directory: string) => Promise<boolean>,
  ): Promise<void> {
    return this.request(input, operation, async () => {
      if (!(await directoryExists(input.workingDirectory)))
        throw this.missingDirectory(input, operation);
    });
  }

  summary(
    binding: OpenCodeSessionBinding,
    running = false,
    mcpNotices?: ReadonlyArray<SessionMcpNotice>,
  ): AgentSessionSummary {
    const summary: AgentSessionSummary = {
      externalSessionId: binding.detail.id,
      runtimeKind: "opencode",
      workingDirectory: binding.detail.location.directory,
      sessionAssociation: binding.scope,
      startedAt: iso(binding.detail.time.created),
      status: running ? "running" : "idle",
    };
    if (binding.detail.title) summary.title = binding.detail.title;
    const model = selectedModel(binding.detail);
    if (model) summary.model = model;
    if (mcpNotices && mcpNotices.length > 0) summary.mcpNotices = [...mcpNotices];
    return summary;
  }

  /**
   * The root session whose role policy a session uses: its topmost bound ancestor. A delegated
   * child uses the policy of the workflow session that started it.
   */
  policySessionId(detail: SessionInfo): string {
    let current = detail;
    const seen = new Set([detail.id]);
    while (current.parentID && !seen.has(current.parentID)) {
      const parent = this.bindings.get(current.parentID);
      if (!parent) break;
      seen.add(parent.detail.id);
      current = parent.detail;
    }
    return current.id;
  }

  admit(
    ref: SessionRef,
    scope: RuntimeSessionScope,
    detail: SessionInfo,
    prepared = false,
    mcpOverrides?: ReadonlyArray<{ readonly name: string; readonly enabled: boolean }>,
  ): OpenCodeSessionBinding {
    const previous = this.bindings.get(detail.id);
    if (
      previous &&
      (previous.ref.runnerId !== ref.runnerId ||
        previous.ref.workspaceId !== ref.workspaceId ||
        previous.ref.workingDirectory !== ref.workingDirectory ||
        !agentSessionScopesEqual(previous.scope, scope))
    )
      throw this.requester.operationError(
        ref,
        "attach the conversation",
        "identity_mismatch",
        "The conversation already has a different OpenDucktor association.",
      );
    const effectiveMcpOverrides = mcpOverrides ?? previous?.mcpOverrides;
    const binding: OpenCodeSessionBinding = {
      ref,
      scope,
      detail,
      prepared: prepared || previous?.prepared === true,
    };
    if (effectiveMcpOverrides !== undefined) {
      binding.mcpOverrides = effectiveMcpOverrides;
    }
    this.bindings.set(detail.id, binding);
    this.hooks.admitted(binding);
    return binding;
  }

  private mcpContext(): OpenCodeSessionMcpContext {
    return {
      client: this.client,
      bindings: this.bindings,
      hooks: this.hooks,
      resolveWorkflowRolePolicy: this.options.resolveWorkflowRolePolicy,
      policySessionId: (detail) => this.policySessionId(detail),
      readSession: (ref, operation) => this.readSession(ref, operation),
    };
  }

  private withPreparedSessionMcp<T>(
    input: {
      readonly sessionId: string;
      readonly directory: string;
      readonly mcpPlan?: StartAgentSessionInput["mcpPlan"];
      readonly identity: OperationIdentity;
    },
    run: (prepared: PreparedOpenCodeSessionMcp) => Promise<T>,
  ): Promise<T> {
    return withPreparedOpenCodeSessionMcp(this.mcpContext(), input, run);
  }

  private async readBinding(
    input: ResumeAgentSessionInput,
    generation: number,
  ): Promise<SessionInfo> {
    assertAgentRuntimePolicyBinding(input, "bind the OpenCode conversation");
    const previous = this.bindings.get(input.externalSessionId);
    if (
      previous &&
      (previous.ref.runnerId !== input.runnerId ||
        previous.ref.workspaceId !== input.workspaceId ||
        previous.ref.workingDirectory !== input.workingDirectory ||
        !agentSessionScopesEqual(previous.scope, input.sessionScope))
    )
      throw this.requester.operationError(
        input,
        "attach the conversation",
        "identity_mismatch",
        "The conversation already has a different OpenDucktor association.",
      );
    const detail = await this.readSession(input, "attach the conversation");
    this.assertCurrent(input, generation);
    return detail;
  }

  async bind(
    input: ResumeAgentSessionInput,
    generation = this.generation(input.externalSessionId),
  ): Promise<OpenCodeSessionBinding> {
    const { binding } = await this.bindWithMcpNotices(input, generation);
    return binding;
  }

  private async bindWithMcpNotices(
    input: ResumeAgentSessionInput,
    generation = this.generation(input.externalSessionId),
  ): Promise<{
    readonly binding: OpenCodeSessionBinding;
    readonly mcpNotices: SessionMcpNotice[];
  }> {
    const detail = await this.readBinding(input, generation);
    return this.request(input, "install session controls", async () => {
      await this.hooks.ensureMcp(input);
      this.assertCurrent(input, generation);
      return this.withPreparedSessionMcp(
        {
          sessionId: detail.id,
          directory: input.workingDirectory,
          mcpPlan: input.mcpPlan,
          identity: input,
        },
        async (preparedMcp) => {
          this.assertCurrent(input, generation);
          const install = detail.parentID ? installOpenCodePolicy : installOpenCodeRootPolicy;
          await install({
            client: this.client,
            detail,
            identity: input,
            scope: input.sessionScope,
            policySessionId: this.policySessionId(detail),
            resolveWorkflowRolePolicy: this.options.resolveWorkflowRolePolicy,
            systemPrompt: input.systemPrompt,
            mcpDenyRules: preparedMcp.mcpDenyRules,
          });
          this.assertCurrent(input, generation);
          return {
            binding: this.admit(
              input,
              input.sessionScope,
              detail,
              true,
              preparedMcp.effectiveOverrides,
            ),
            mcpNotices: preparedMcp.mcpNotices,
          };
        },
      );
    });
  }

  async startSession(input: StartAgentSessionInput): Promise<AgentSessionSummary> {
    assertAgentRuntimePolicyBinding(input, "start the OpenCode conversation");
    return this.request(input, "start the conversation", async () => {
      await this.requester.readMigration(input, "start the conversation");
      const settings = await compileCreationSettings(
        this.client,
        input,
        await this.options.resolveCreationSettings(input.sessionScope),
      );
      await this.hooks.ensureMcp(input);
      const policy = resolveOpencodeSessionPolicy(
        input,
        null,
        OPENCODE_RUNTIME_DESCRIPTOR,
        "start the conversation",
        this.options.resolveWorkflowRolePolicy,
      );
      const request: OpenCodeRequestDraft<Parameters<OpenCodeClient["session"]["create"]>[0]> = {
        location: { directory: input.workingDirectory },
        permissions: policy.permission.map(compilePermissionRule),
      };
      if (policy.title) request.title = policy.title;
      if (input.model) {
        request.model = nativeModelSelection(input.model);
        if (input.model.profileId) request.agent = input.model.profileId;
      }
      assertAgentWorkStartCurrent(input);
      const detail = await this.client.session.create(request);
      const sessionID = newSessionIdSchema.parse(detail).id;
      const ref: SessionRef = {
        runnerId: input.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind: "opencode",
        workingDirectory: input.workingDirectory,
        externalSessionId: sessionID,
      };
      try {
        this.requester.verifySession(detail, input);
        return await this.withPreparedSessionMcp(
          {
            sessionId: sessionID,
            directory: input.workingDirectory,
            mcpPlan: input.mcpPlan,
            identity: ref,
          },
          async (preparedMcp) => {
            await installOpenCodeRootPolicy({
              client: this.client,
              detail,
              identity: ref,
              scope: input.sessionScope,
              policySessionId: sessionID,
              resolveWorkflowRolePolicy: this.options.resolveWorkflowRolePolicy,
              systemPrompt: input.systemPrompt,
              creationSettings: settings,
              mcpDenyRules: preparedMcp.mcpDenyRules,
              native: [],
            });
            return this.summary(
              this.admit(
                ref,
                input.sessionScope,
                await this.readSession(ref, "confirm the new conversation"),
                true,
                preparedMcp.effectiveOverrides,
              ),
              false,
              preparedMcp.mcpNotices,
            );
          },
        );
      } catch (cause) {
        return this.cleanupNewSession(sessionID, cause);
      }
    });
  }

  async cleanupNewSession(sessionID: string, cause: unknown): Promise<never> {
    try {
      await this.client.session.remove({ sessionID });
    } catch (cleanup) {
      throw new AggregateError(
        [cause, cleanup],
        `OpenCode conversation '${sessionID}' failed setup and cleanup. Remove the unused conversation in OpenCode before retrying. ${String(cause)}; ${String(cleanup)}`,
      );
    }
    throw cause;
  }

  /** Binds an existing conversation for a resume. A prepared binding is read again. */
  private async bindForResume(
    input: ResumeAgentSessionInput | ContinueInterruptedAgentTurnInput,
    generation: number,
  ): Promise<{
    readonly binding: OpenCodeSessionBinding;
    readonly mcpNotices: SessionMcpNotice[];
  }> {
    if (this.bindings.get(input.externalSessionId)?.prepared) {
      return {
        binding: this.admit(
          input,
          input.sessionScope,
          await this.readBinding(input, generation),
          true,
        ),
        mcpNotices: [],
      };
    }
    return this.bindWithMcpNotices(input, generation);
  }

  async resumeSession(input: ResumeAgentSessionInput): Promise<AgentSessionSummary> {
    const { binding, mcpNotices } = await this.bindForResume(
      input,
      this.generation(input.externalSessionId),
    );
    input.onWorkAccepted?.();
    const active = await this.request(input, "read session activity", () =>
      this.client.session.active(),
    );
    return this.summary(binding, Boolean(active[binding.detail.id]), mcpNotices);
  }

  /**
   * Continues the unfinished latest turn with a prompt that has no input. OpenCode leaves the empty
   * user row out of the model context and runs its loop on the stored history.
   */
  async continueInterruptedTurn(
    input: ContinueInterruptedAgentTurnInput,
  ): Promise<AgentSessionSummary> {
    const generation = this.generation(input.externalSessionId);
    const { binding, mcpNotices } = await this.bindForResume(input, generation);
    const [active, latestTurn] = await this.request(input, "read the interrupted turn", () =>
      Promise.all([
        this.client.session.active().then((sessions) => Boolean(sessions[binding.detail.id])),
        readOpenCodeLatestTurn(this.client, binding.detail.id),
      ]),
    );
    if (active)
      throw interruptedTurnResumeError({
        reason: "live_turn",
        message: `OpenCode session '${input.externalSessionId}' has a live turn.`,
      });
    if (latestTurn !== "unfinished")
      throw interruptedTurnResumeError({
        reason: latestTurn === "completed" ? "completed_turn" : "ineligible_turn_state",
        message:
          latestTurn === "completed"
            ? `OpenCode session '${input.externalSessionId}' has a completed latest turn.`
            : `OpenCode session '${input.externalSessionId}' has no turn to continue.`,
      });
    await this.request(input, "continue the interrupted turn", async () => {
      await Promise.all([
        this.hooks.restoreMcp(input),
        this.hooks.restoreMcpActivations?.(input.externalSessionId, input),
      ]);
      await this.putRootInstructions(input, binding);
      this.assertCurrent(input, generation);
      assertAgentWorkStartCurrent(input);
      const sending = this.client.session.prompt({
        sessionID: input.externalSessionId,
        text: "",
        delivery: "queue",
      });
      input.onWorkIssued?.();
      await sending;
      input.onWorkAccepted?.();
    });
    return this.summary(binding, true, mcpNotices);
  }

  async forkSession(input: ForkAgentSessionInput): Promise<AgentSessionSummary> {
    assertAgentRuntimePolicyBinding(input, "fork the OpenCode conversation");
    const sourceRef: SessionRef = {
      ...input,
      workingDirectory: input.sourceWorkingDirectory ?? input.workingDirectory,
      externalSessionId: input.parentExternalSessionId,
    };
    return this.request(sourceRef, "fork the conversation", async () => {
      if (input.forkPoint && input.runtimeHistoryAnchor)
        throw this.requester.operationError(
          sourceRef,
          "fork the conversation",
          "unsupported_operation",
          "A reply fork cannot also use a legacy history boundary.",
          "Select one completed reply and fork again.",
        );
      const source = await this.readSession(sourceRef, "verify the fork source");
      if (input.forkPoint && source.parentID)
        throw this.requester.operationError(
          sourceRef,
          "fork the conversation",
          "unsupported_operation",
          "Forking a delegated child conversation is not supported.",
          "Open the root conversation and select a completed reply.",
        );
      if (
        input.activeForkMessageId &&
        !(await readMessages(this.client, source.id)).some(
          (row) => row.type === "user" && row.id === input.activeForkMessageId,
        )
      )
        throw new Error(
          "OpenCode has not saved this input. Wait for the turn to finish before forking.",
        );
      const boundary = input.forkPoint
        ? await readReplyForkBoundary(this.client, sourceRef, input.forkPoint.messageId)
        : undefined;
      const native = forkNativePermissions(source, sourceRef);
      const settings = await compileCreationSettings(
        this.client,
        input,
        await this.options.resolveCreationSettings(input.sessionScope),
      );
      if (!input.forkPoint) await this.hooks.ensureMcp(input);
      const request: OpenCodeRequestDraft<Parameters<OpenCodeClient["session"]["fork"]>[0]> = {
        sessionID: source.id,
      };
      if (input.runtimeHistoryAnchor) request.before = input.runtimeHistoryAnchor;
      if (boundary?.type === "before") request.before = boundary.messageID;
      assertAgentWorkStartCurrent(input);
      let detail = await this.client.session.fork(request);
      const sessionID = newSessionIdSchema.parse(detail).id;
      if (sessionID === source.id)
        throw this.requester.operationError(
          sourceRef,
          "fork the conversation",
          "identity_mismatch",
          "The native fork did not return a distinct conversation with the requested source.",
        );
      const ref: SessionRef = {
        ...sourceRef,
        workingDirectory: input.workingDirectory,
        externalSessionId: sessionID,
      };
      try {
        this.requester.verifySession(detail, {
          ...ref,
          workingDirectory: sourceRef.workingDirectory,
        });
        if (boundary) {
          checkReplyForkBoundary(sourceRef, detail, boundary);
          await requireIdleFork(this.client, ref);
        } else if (detail.fork?.sessionID !== source.id)
          throw this.requester.operationError(
            sourceRef,
            "fork the conversation",
            "identity_mismatch",
            "The native fork did not return the requested source conversation.",
          );
        if (input.activeForkMessageId) await requireIdleFork(this.client, ref);
        if (sourceRef.workingDirectory !== ref.workingDirectory) {
          await this.client.session.move({ sessionID, directory: ref.workingDirectory });
          detail = await this.readSession(ref, "confirm the fork destination");
        }
        if (input.forkPoint) await this.hooks.ensureMcp(input);
        assertAgentWorkStartCurrent(input);
        return await this.withPreparedSessionMcp(
          {
            sessionId: sessionID,
            directory: ref.workingDirectory,
            mcpPlan: input.mcpPlan,
            identity: ref,
          },
          async (preparedMcp) => {
            assertAgentWorkStartCurrent(input);
            await installOpenCodeRootPolicy({
              client: this.client,
              detail,
              identity: ref,
              scope: input.sessionScope,
              policySessionId: sessionID,
              resolveWorkflowRolePolicy: this.options.resolveWorkflowRolePolicy,
              systemPrompt: input.systemPrompt,
              creationSettings: settings,
              mcpDenyRules: preparedMcp.mcpDenyRules,
              native,
            });
            const title = resolveOpencodeSessionPolicy(
              input,
              sessionID,
              OPENCODE_RUNTIME_DESCRIPTOR,
              "fork the conversation",
              this.options.resolveWorkflowRolePolicy,
            ).title;
            if (title) await this.client.session.update({ sessionID: detail.id, title });
            if (input.model) await this.updateNativeModel(ref, input.model);
            const confirmed = await this.readSession(ref, "confirm the fork");
            if (boundary) {
              checkReplyForkBoundary(sourceRef, confirmed, boundary);
              await requireIdleFork(this.client, ref);
            }
            return this.summary(
              this.admit(ref, input.sessionScope, confirmed, true, preparedMcp.effectiveOverrides),
              false,
              preparedMcp.mcpNotices,
            );
          },
        );
      } catch (cause) {
        return this.cleanupNewSession(sessionID, cause);
      }
    });
  }

  private requirePreparedBinding(
    input: SendAgentUserMessageInput | ResumeAgentSessionInput | OpenCodeGoalControlInput,
  ): OpenCodeSessionBinding {
    assertAgentRuntimePolicyBinding(input, "use the OpenCode conversation");
    const binding = this.bindings.get(input.externalSessionId);
    if (!binding?.prepared)
      throw this.requester.operationError(
        input,
        "send input",
        "session_not_found",
        "The conversation is not prepared for messages.",
        "Reopen the chat before sending.",
      );
    if (
      !agentSessionRefsEqual(binding.ref, input) ||
      !agentSessionScopesEqual(binding.scope, input.sessionScope)
    )
      throw this.requester.operationError(
        input,
        "send input",
        "identity_mismatch",
        "The conversation has a different OpenDucktor association.",
      );
    return binding;
  }

  /**
   * Sends user input. `joinWaitingSteer` sends it as a steer: OpenCode delivers all waiting steers
   * in one step, but a queued input after them in a step of its own (`SessionInbox.promote`), so
   * the agent reads a waiting notice, such as a task result that Stop session kept, with the input.
   */
  async sendUserMessage(
    input: SendAgentUserMessageInput,
    options?: {
      signal?: AbortSignal;
      onSent?: () => void;
      assertCommandIdle?: () => void;
      joinWaitingSteer?: boolean;
    },
  ): Promise<AcceptedAgentInput> {
    const delivery = options?.joinWaitingSteer ? "steer" : nativeDelivery(input);
    let submitted = false;
    const onSent = () => {
      submitted = true;
      options?.onSent?.();
    };
    const generation = this.generation(input.externalSessionId);
    return this.request<AcceptedAgentInput>(input, "send input", async () => {
      options?.signal?.throwIfAborted();
      const binding = this.requirePreparedBinding(input);
      const commands = input.parts.filter((part) => part.kind === "slash_command");
      if (commands.length > 1) throw new Error("Use one slash command per submission.");
      if (commands[0] && isManualSessionCompactionSlashCommand(commands[0].command)) {
        if (
          input.parts.some(
            (part) => part.kind !== "slash_command" && (part.kind !== "text" || part.text.trim()),
          )
        )
          throw new Error("Submit /compact without other input.");
        this.assertCurrent(input, generation);
        options?.signal?.throwIfAborted();
        const sending = this.client.session.compact({
          sessionID: input.externalSessionId,
          delivery: nativeDelivery(input),
        });
        onSent();
        const item = z
          .object({
            id: z.string().min(1),
            sessionID: z.string().min(1),
            type: z.literal("compaction"),
          })
          .parse(await sending);
        if (item.sessionID !== input.externalSessionId)
          throw this.requester.operationError(
            input,
            "accept compaction",
            "identity_mismatch",
            "OpenCode accepted compaction for a different conversation.",
          );
        return { type: "command_accepted", commandName: "compact", inputId: item.id };
      }
      await Promise.all([
        this.hooks.restoreMcp(input),
        this.hooks.restoreMcpActivations?.(input.externalSessionId, input),
      ]);
      if (input.delivery !== "steer") await this.putRootInstructions(input, binding);
      this.assertCurrent(input, generation);
      const parts = input.parts.filter((part) => part.kind !== "slash_command");
      if (input.handoff?.historyPrefix)
        parts.unshift({ kind: "text", text: input.handoff.historyPrefix });
      const encoded = buildOpenCodePromptText(parts);
      const files = [
        ...encoded.fileReferences.map((reference) => ({
          uri: pathToFileURL(resolve(input.workingDirectory, reference.file.path)).href,
          name: reference.file.name,
          mention: {
            start: reference.sourceText.start,
            end: reference.sourceText.end,
            text: reference.sourceText.value,
          },
        })),
        ...input.parts.flatMap((part) =>
          part.kind === "attachment"
            ? [
                {
                  uri: pathToFileURL(resolve(input.workingDirectory, part.attachment.path)).href,
                  name: part.attachment.name,
                },
              ]
            : [],
        ),
      ];
      const payload: OpenCodeRequestDraft<Parameters<OpenCodeClient["session"]["prompt"]>[0]> = {
        sessionID: input.externalSessionId,
        text: encoded.text,
      };
      if (files.length) payload.files = files;
      if (encoded.subagentReferences.length)
        payload.agents = encoded.subagentReferences.map((reference) => ({
          name: reference.subagent.name,
          mention: {
            start: reference.sourceText.start,
            end: reference.sourceText.end,
            text: reference.sourceText.value,
          },
        }));
      if (encoded.skillReferences.length)
        payload.skills = encoded.skillReferences.map((reference) => ({
          id: reference.skill.id,
          mention: {
            start: reference.sourceText.start,
            end: reference.sourceText.end,
            text: reference.sourceText.value,
          },
        }));
      if (commands[0]) {
        this.assertCurrent(input, generation);
        options?.signal?.throwIfAborted();
        options?.assertCommandIdle?.();
        const sending = this.client.session.command({
          ...payload,
          name: commands[0].command.trigger,
          delivery,
        });
        onSent();
        await sending;
        return { type: "command_accepted", commandName: commands[0].command.trigger };
      }
      if (!payload.text.trim() && !files.length)
        throw new Error("Enter a message or attach a file.");
      this.assertCurrent(input, generation);
      options?.signal?.throwIfAborted();
      // The host names the message, so a later live event can settle a send without an answer.
      const messageId = input.handoff?.admissionId ?? createOpenCodeMessageId();
      const sending = this.client.session.prompt({
        ...payload,
        id: messageId,
        delivery,
      });
      onSent();
      const unknownResult = (cause: unknown) =>
        new AgentSessionMessageAcceptanceUnknownError({
          externalSessionId: input.externalSessionId,
          messageId,
          cause,
        });
      let item: Awaited<typeof sending>;
      try {
        item = await sending;
      } catch (cause) {
        if (!isConclusiveAnswer(cause)) throw unknownResult(cause);
        throw cause;
      }
      // OpenCode answered OK, so it took the input. Only the answer can be unreadable.
      try {
        if (item.sessionID !== input.externalSessionId)
          throw this.requester.operationError(
            input,
            "accept input",
            "identity_mismatch",
            "OpenCode accepted the input for a different conversation.",
          );
        const accepted = projectInboxUser(item);
        const model = selectedModel(binding.detail);
        if (model) accepted.model = model;
        if (input.submissionId) accepted.submissionId = input.submissionId;
        return accepted;
      } catch (cause) {
        throw unknownResult(cause);
      }
    }).catch((cause: Error) => {
      if (!submitted) throw new AgentSessionMessageRefusedError(cause);
      throw cause;
    });
  }

  /**
   * One stateless model answer. OpenCode `generate.text` keeps no session and gives the model no
   * tools. It takes no system prompt, so the instructions start the prompt. `signal` cancels the
   * HTTP request.
   */
  async generateText(input: AgentTextGenerationInput, signal: AbortSignal): Promise<string> {
    const model = nativeModelSelection(input.model);
    const identity = { runnerId: input.runnerId, workspaceId: input.workspaceId };
    return this.request(identity, "generate text", async () => {
      await this.hooks.awaitGenerationModel(identity, model, signal);
      return (
        await this.client.experimental.generate.text(
          { prompt: `${input.instructions}\n\n${input.prompt}`, model },
          { signal },
        )
      ).text;
    });
  }

  /**
   * One model answer of `answerSchema`. OpenCode cannot constrain the answer, so the instructions
   * hold its JSON Schema, and the answer is the JSON object of the answer text.
   */
  async generateJson<Answer>(
    input: AgentJsonGenerationInput<Answer>,
    signal: AbortSignal,
  ): Promise<Answer> {
    // `generate.text` has no output schema option (`@opencode/client` 2.2.5 to 2.4.1).
    const text = await this.generateText(
      { ...input, instructions: agentJsonSchemaInstructions(input) },
      signal,
    );
    return readAgentJsonAnswer("OpenCode", text, input.answerSchema);
  }

  /**
   * Runs the native `/goal` command. The goal plugin reports each goal change with its `changed`
   * event, so this method returns no goal state. `delivery` applies to the kickoff of a new goal.
   */
  async controlGoal(
    input: OpenCodeGoalControlInput,
    options: { delivery: "queue" | "steer"; onSent?: (() => void) | undefined },
  ): Promise<void> {
    let submitted = false;
    // OpenCode has no /goal command, so it ran nothing and the caller can send it again.
    let commandMissing = false;
    const generation = this.generation(input.externalSessionId);
    await this.request(input, goalOperation(input.command), async () => {
      const binding = this.requirePreparedBinding(input);
      await Promise.all([
        this.hooks.restoreMcp(input),
        this.hooks.restoreMcpActivations?.(input.externalSessionId, input),
      ]);
      // A new goal starts a turn, which needs the current instructions, as a new message does.
      if (input.command.kind === "set" && options.delivery === "queue")
        await this.putRootInstructions(input, binding);
      this.assertCurrent(input, generation);
      const sending = this.client.session.command({
        sessionID: input.externalSessionId,
        name: "goal",
        text: openCodeGoalCommandText(input.command),
        delivery: options.delivery,
      });
      submitted = true;
      input.onWorkIssued?.();
      options.onSent?.();
      await sending.catch((cause: Error) => {
        if (!isCommandNotFoundError(cause)) throw cause;
        commandMissing = true;
        throw new Error(OPENCODE_GOAL_PLUGIN_OFF_MESSAGE, { cause });
      });
      input.onWorkAccepted?.();
    }).catch((cause: Error) => {
      if (!submitted || commandMissing) throw new AgentSessionMessageRefusedError(cause);
      throw cause;
    });
  }

  async updateNativeModel(
    ref: SessionRef & AgentWorkStartOptions,
    model: NonNullable<UpdateAgentSessionModelInput["model"]>,
  ): Promise<void> {
    const request: Parameters<OpenCodeClient["session"]["switchModel"]>[0] = {
      sessionID: ref.externalSessionId,
      model: nativeModelSelection(model),
    };
    assertAgentWorkStartCurrent(ref);
    const updating = this.client.session.switchModel(request);
    ref.onWorkIssued?.();
    await updating;
    if (model.profileId) {
      assertAgentWorkStartCurrent(ref);
      const selecting = this.client.session.switchAgent({
        sessionID: ref.externalSessionId,
        agent: model.profileId,
      });
      ref.onWorkIssued?.();
      await selecting;
    }
    ref.onWorkAccepted?.();
  }

  async updateSessionModel(input: UpdateAgentSessionModelInput): Promise<void> {
    await this.readSession(input, "change the selected model");
    if (!input.model)
      throw this.requester.operationError(
        input,
        "clear the selected model",
        "unsupported_operation",
        "OpenCode V2 requires an explicit model.",
        "Select a model from the runtime catalog.",
      );
    await this.request(input, "change the selected model", () =>
      this.updateNativeModel(input, input.model!),
    );
    input.onWorkAccepted?.();
  }

  async updateSessionTitle(
    input: AgentSessionControlUpdateTitleInput,
  ): Promise<AgentSessionTitleUpdateResult> {
    const binding = this.bindings.get(input.externalSessionId);
    if (!binding) return { status: "not_attached" };
    await this.readSession(input, "rename the conversation");
    await this.request(input, "rename the conversation", () =>
      this.client.session.update({ sessionID: input.externalSessionId, title: input.title }),
    );
    binding.detail = { ...binding.detail, title: input.title };
    return { status: "renamed", summary: this.summary(binding) };
  }

  /** Interrupts the conversation. Returns whether OpenCode stopped a running execution. */
  async stopSession(input: SessionRef): Promise<boolean> {
    this.generations.set(input.externalSessionId, this.generation(input.externalSessionId) + 1);
    await this.readSession(input, "interrupt the conversation");
    return this.request(input, "interrupt the conversation", async () => {
      const result = await this.client.session.interrupt({ sessionID: input.externalSessionId });
      return result.interrupted === true;
    });
  }
  async releaseSession(input: SessionRef): Promise<SessionRef[]> {
    const binding = this.bindings.get(input.externalSessionId);
    if (binding && !agentSessionRefsEqual(binding.ref, input))
      throw this.requester.operationError(
        input,
        "release the conversation",
        "identity_mismatch",
        "The attached conversation has another directory.",
      );
    const refs = [input];
    const seen = new Set([input.externalSessionId]);
    for (const parent of refs)
      for (const child of this.bindings.values())
        if (
          child.detail.parentID === parent.externalSessionId &&
          child.ref.runnerId === input.runnerId &&
          child.ref.workspaceId === input.workspaceId &&
          child.ref.workingDirectory === input.workingDirectory &&
          child.ref.runtimeKind === input.runtimeKind &&
          !seen.has(child.detail.id)
        ) {
          seen.add(child.detail.id);
          refs.push(child.ref);
        }
    for (const ref of refs) {
      this.generations.set(ref.externalSessionId, this.generation(ref.externalSessionId) + 1);
      this.bindings.delete(ref.externalSessionId);
    }
    return refs;
  }
  async loadSessionHistory(input: LoadAgentSessionHistoryInput) {
    const detail = await this.readNativeSession(input, "read history");
    return this.request(input, "read history", async () => {
      const [messages, inbox] = await Promise.all([
        readOpenCodeTranscript(this.client, detail),
        this.client.session.inbox.list({ sessionID: detail.id }),
      ]);
      const evidence = await readOpenCodeRateEvidence(this.client, detail, messages, () =>
        readOpenCodeTranscript(this.client, detail),
      );
      const history = this.hooks.projectHistory(
        detail.id,
        evidence.messages,
        inbox,
        evidence.rates,
      );
      if (detail.fork)
        history.unshift({
          role: "system",
          messageId: `${detail.id}:fork`,
          timestamp: iso(detail.time.created),
          text: `Forked from conversation '${detail.fork.sessionID}'.`,
          notice: {
            tone: "info",
            reason: "session_forked",
            title: "Conversation forked",
            parentExternalSessionId: detail.fork.sessionID,
          },
          parts: [],
        });
      return history;
    });
  }
  async loadSessionTodos(input: LoadAgentSessionTodosInput): Promise<never> {
    throw this.requester.operationError(
      input,
      "read native todos",
      "unsupported_operation",
      "OpenCode V2 has no native session todo API.",
      "Use the retained conversation and OpenDucktor task data.",
    );
  }
  async resolveSessionParent(input: SessionRef): Promise<string | null> {
    return (await this.readNativeSession(input, "read the parent conversation")).parentID ?? null;
  }
  async loadRuntimeCatalog(input: LoadAgentRuntimeCatalogInput) {
    return readCatalog(this.requester, input.workingDirectory);
  }
  async searchFiles(input: SearchAgentFilesInput) {
    return this.request(input, "search files", async () =>
      (
        await this.client.file.find({
          location: { directory: input.workingDirectory },
          query: input.query,
          limit: 100,
        })
      ).data.map((file) => ({
        id: file.path,
        name: basename(file.path),
        path: file.path,
        kind:
          file.type === "directory"
            ? ("directory" as const)
            : detectAgentFileReferenceKind({ filePath: file.path }),
      })),
    );
  }
  async loadSessionDiff(input: LoadAgentSessionDiffInput) {
    await this.readNativeSession(input, "read session diff");
    const request: OpenCodeRequestDraft<Parameters<OpenCodeClient["session"]["diff"]>[0]> = {
      sessionID: input.externalSessionId,
    };
    if (input.runtimeHistoryAnchor) request.to = input.runtimeHistoryAnchor;
    return this.request(input, "read session diff", async () =>
      (await this.client.session.diff(request)).map((diff) => ({
        file: diff.file,
        type: diff.status,
        additions: diff.additions,
        deletions: diff.deletions,
        diff: diff.patch,
      })),
    );
  }
  async loadFileStatus(input: LoadAgentFileStatusInput) {
    return this.request(input, "read file status", async () =>
      (await this.client.vcs.status({ location: { directory: input.workingDirectory } })).data.map(
        (file) => ({ path: file.file, status: file.status, staged: false }),
      ),
    );
  }
  async loadSessionMcpServers(input: SessionRef): Promise<SessionLiveMcpServersResponse> {
    if (input.runtimeKind !== "opencode")
      throw this.requester.operationError(
        input,
        "read session MCP servers",
        "identity_mismatch",
        "The selected conversation uses a different runtime.",
      );
    const binding = this.bindings.get(input.externalSessionId);
    if (!binding || !agentSessionRefsEqual(binding.ref, input)) {
      return { availability: "not_live" };
    }
    return this.request(input, "read session MCP servers", () =>
      readOpenCodeLiveMcpServers(this.mcpContext(), input),
    );
  }
}

/**
 * A new turn waits in the native queue, so it never joins running work. A steer joins the
 * running turn at its next step, or starts a turn when the session is idle.
 */
const nativeDelivery = (input: SendAgentUserMessageInput): "queue" | "steer" =>
  input.delivery === "steer" ? "steer" : "queue";

/**
 * A typed OpenCode error or an HTTP error status proves that OpenCode refused the input. A lost
 * connection or an unreadable answer does not, because OpenCode can still store the message.
 */
const isConclusiveAnswer = (cause: unknown): boolean =>
  !(cause instanceof ClientError) || cause.reason === "UnexpectedStatus";
