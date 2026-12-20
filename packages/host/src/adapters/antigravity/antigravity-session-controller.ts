import { isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import {
  type LoadSessionRequest,
  methods,
  type SessionInfo,
} from "@agentclientprotocol/sdk/unstable";
import {
  type AgentSessionLiveRef,
  type AgentSessionForkPoint,
  type RuntimeSessionScope,
  type AgentSessionTranscriptEvent,
  type AntigravityMode,
  isWorkflowDesignerSessionScope,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
} from "@openducktor/contracts";
import type {
  AgentModelSelection,
  AgentSessionHistoryMessage,
  AgentSessionSummary,
  WorkflowRolePolicyResolver,
} from "@openducktor/core";
import {
  type SystemPromptHistoryContext,
  historyTail,
  withSystemPromptHistoryMessage,
} from "../agent-sessions/system-prompt-history-message";
import type {
  WorkflowsMcpReadiness,
  WorkflowsMcpReadinessWatch,
} from "../../application/mcp/workflows/workflows-mcp-readiness";
import type { AntigravityAgentConnection } from "./antigravity-agent-connection";
import type { AntigravityLivePublisher } from "./antigravity-live-change";
import {
  AntigravityLiveSession,
  type AntigravityLiveSessionInput,
} from "./antigravity-live-session";
import { antigravitySessionMeta } from "./antigravity-native-contract";
import {
  type AntigravityMcpServerConfig,
  antigravityManagedMcpServers,
  replayAntigravitySession,
} from "./antigravity-native-sessions";
import { readAntigravityUserBlocks, toAntigravityUserMessage } from "./antigravity-prompt";
import { toAntigravitySessionApprovals } from "./antigravity-session-mode";
import type { AntigravitySessionRegistry } from "./antigravity-session-registry";
import { AntigravityTranscript } from "./antigravity-transcript";

/** Stop waits this long for the runtime to end the turn. */
const STOP_DEADLINE_MS = 10_000;

/**
 * A Workflow designer session waits this long for the connected call of its
 * `openducktor_workflows` server after `session/new` or `session/load` returns. It is the MCP
 * connect limit of the OpenCode bridge. It covers the process start, the 10 s bridge request limit
 * of the ready call, and the MCP initialization.
 */
const WORKFLOWS_READY_DEADLINE_MS = 30_000;

export type AntigravitySessionControllerOptions = {
  readonly connection: AntigravityAgentConnection;
  readonly sessions: AntigravitySessionRegistry;
  readonly attachmentStageDirectory: string;
  readonly resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  readonly publish: AntigravityLivePublisher;
  /** ACP reports no MCP server status, so a designer session waits for the connected call. */
  readonly workflowsReadiness: Pick<WorkflowsMcpReadiness, "watch">;
  readonly stopDeadlineMs?: number;
};

export type AntigravityStartInput = {
  readonly runnerId: string;
  readonly workspaceId: string;
  readonly workingDirectory: string;
  readonly sessionScope: RuntimeSessionScope;
  readonly systemPrompt: string;
  readonly model?: AgentModelSelection | undefined;
  readonly managedMcpServer: AntigravityMcpServerConfig;
  /** The session mode that the runtime setting gives the session scope. */
  readonly mode: AntigravityMode;
};

export type AntigravityForkInput = AntigravityStartInput & {
  readonly source: AgentSessionLiveRef;
  readonly knownIds: ReadonlySet<string>;
  readonly activeForkMessageId?: string | undefined;
  readonly forkPoint?: AgentSessionForkPoint | undefined;
};

export type AntigravityReattachInput = AgentSessionLiveRef & {
  readonly sessionScope: RuntimeSessionScope;
  readonly systemPrompt?: string | undefined;
  readonly model?: AgentModelSelection | undefined;
  /** The listed entry. Antigravity does not list a session that got no message. */
  readonly nativeSession: SessionInfo | null;
  readonly managedMcpServer: AntigravityMcpServerConfig;
  /** The session mode that the runtime setting gives the session scope. */
  readonly mode: AntigravityMode;
};

/**
 * Opens, reopens, and closes the live sessions of one shared `agy acp` process. Each session owns
 * its state, and the registry routes the native updates and requests to it.
 */
export class AntigravitySessionController {
  private readonly connection: AntigravityAgentConnection;
  private readonly sessions: AntigravitySessionRegistry;

  constructor(private readonly options: AntigravitySessionControllerOptions) {
    this.connection = options.connection;
    this.sessions = options.sessions;
  }

  /** A transcript that reads replayed user messages in the directory of its session. */
  private newTranscript(sessionId: string, workingDirectory: string): AntigravityTranscript {
    return new AntigravityTranscript(
      sessionId,
      (blocks) =>
        toAntigravityUserMessage(
          readAntigravityUserBlocks(
            blocks,
            workingDirectory,
            this.options.attachmentStageDirectory,
          ),
        ),
      () => this.connection.now(),
      this.connection.supportsFork,
    );
  }

  private isReadOnly(sessionScope: RuntimeSessionScope, externalSessionId: string): boolean {
    if (sessionScope.subagent) return sessionScope.subagent.binding.rolePolicy.readOnly;
    return (
      sessionScope.kind === "workflow" &&
      this.options.resolveWorkflowRolePolicy({ ...sessionScope, externalSessionId }).readOnly
    );
  }

  private createSession({
    mode,
    ...input
  }: Omit<AntigravityLiveSessionInput, "readOnly" | "transcript" | "approvals"> & {
    mode: AntigravityMode;
  }): AntigravityLiveSession {
    const readOnly = this.isReadOnly(input.sessionScope, input.ref.externalSessionId);
    const session = new AntigravityLiveSession(
      {
        ...input,
        approvals: toAntigravitySessionApprovals(mode, readOnly),
        readOnly,
        transcript: this.newTranscript(input.ref.externalSessionId, input.ref.workingDirectory),
      },
      this.connection,
      this.options.publish,
    );
    this.sessions.add(session);
    return session;
  }

  private mcpServers(
    input: Pick<AntigravityStartInput, "managedMcpServer" | "sessionScope">,
    callerBindingId: string,
    externalSessionId: string | null,
  ) {
    return antigravityManagedMcpServers(
      input.managedMcpServer,
      input.sessionScope,
      this.options.resolveWorkflowRolePolicy,
      callerBindingId,
      externalSessionId,
    );
  }

  /**
   * Runs one session activation with a new caller binding. A Workflow designer activation watches
   * its `openducktor_workflows` server before the request that gives the binding to Antigravity,
   * so an early connected call counts. The watch ends with the activation.
   */
  private async activate<Result>(
    sessionScope: RuntimeSessionScope,
    run: (
      callerBindingId: string,
      workflowsServer: WorkflowsMcpReadinessWatch | undefined,
    ) => Promise<Result>,
  ): Promise<Result> {
    const callerBindingId = randomUUID();
    const workflowsServer = isWorkflowDesignerSessionScope(sessionScope)
      ? this.options.workflowsReadiness.watch(callerBindingId)
      : undefined;
    try {
      return await run(callerBindingId, workflowsServer);
    } finally {
      workflowsServer?.release();
    }
  }

  /** Fails the setup when the `openducktor_workflows` server does not report ready in time. */
  private async requireWorkflowsServer(
    watch: WorkflowsMcpReadinessWatch | undefined,
  ): Promise<void> {
    if (!watch) return;
    if (await watch.wait(WORKFLOWS_READY_DEADLINE_MS)) return;
    throw new Error(
      `The ${ODT_WORKFLOWS_MCP_SERVER_NAME} MCP server of this Workflow designer session did not start within ${WORKFLOWS_READY_DEADLINE_MS / 1000} seconds. Check the MCP bridge state in Diagnostics, and check that the @openducktor/mcp command runs. Then try again.`,
    );
  }

  /**
   * Finishes the setup of a native session, or closes it again after a failure. The setup error
   * is the cause that the user needs, so a failed close does not replace it.
   */
  private async finishSetup(
    session: AntigravityLiveSession,
    setup: () => Promise<void>,
  ): Promise<AgentSessionSummary> {
    try {
      await setup();
    } catch (cause) {
      this.sessions.drop(session);
      // An update during the setup can have published the session, so it leaves the live state.
      await this.options
        .publish({ snapshots: [], removedRefs: [session.ref], events: [] })
        .catch(() => undefined);
      if (!this.connection.isReleased && !this.connection.transportClosed()) {
        await this.connection
          .agent()
          .request(methods.agent.session.close, { sessionId: session.ref.externalSessionId })
          .catch(() => undefined);
      }
      throw cause;
    }
    return session.summary();
  }

  startSession(input: AntigravityStartInput): Promise<AgentSessionSummary> {
    return this.activate(input.sessionScope, async (callerBindingId, workflowsServer) => {
      const agent = this.connection.agent();
      const mcpServers = this.mcpServers(input, callerBindingId, null);
      const { result: response, earlyUpdates } = await this.sessions.openNativeSession(
        () =>
          this.connection.request(() =>
            agent.request(methods.agent.session.new, {
              cwd: input.workingDirectory,
              mcpServers,
              _meta: antigravitySessionMeta(input.systemPrompt, mcpServers),
            }),
          ),
        (result) => result.sessionId,
      );
      const ref: AgentSessionLiveRef = {
        runnerId: input.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind: "antigravity",
        workingDirectory: input.workingDirectory,
        externalSessionId: response.sessionId,
      };
      const session = this.createSession({
        ref,
        sessionScope: input.sessionScope,
        systemPrompt: input.systemPrompt,
        title:
          input.sessionScope.kind === "repository" && input.sessionScope.title
            ? input.sessionScope.title
            : response.sessionId,
        startedAt: this.connection.now(),
        callerBindingId,
        mode: input.mode,
      });
      session.open(response.configOptions);
      for (const notification of earlyUpdates) session.applyUpdate(notification.update);
      return this.finishSetup(session, async () => {
        await Promise.all([
          this.requireWorkflowsServer(workflowsServer),
          session.applyMode(response.configOptions),
        ]);
        await session.completeSetup(input.model, {
          admittedRoot: { ...ref, sessionScope: input.sessionScope },
        });
      });
    });
  }

  /** Opens a saved session in its saved directory, with its role instructions and tools. */
  reattachSession(input: AntigravityReattachInput): Promise<AgentSessionSummary> {
    return this.sessions.withGate(input.externalSessionId, async () => {
      this.sessions.assertNotHeldElsewhere(input);
      const existing = this.sessions.get(input.externalSessionId);
      if (existing && !existing.loading) return existing.summary();
      return this.activate(input.sessionScope, (binding, watch) =>
        this.loadSession(input, binding, watch, false),
      );
    });
  }

  forkSession(input: AntigravityForkInput): Promise<AgentSessionSummary> {
    const { source } = input;
    return this.sessions.withGate(source.externalSessionId, async () => {
      if (!this.connection.supportsFork)
        throw new Error("This Antigravity profile does not support session forks.");
      if (!isAbsolute(input.workingDirectory))
        throw new Error("Select an absolute working directory for the Antigravity fork.");
      this.sessions.assertNotHeldElsewhere(source);
      const held = this.sessions.find(source);
      const messageId = input.forkPoint?.messageId;
      let cursorId: string | undefined;
      if (input.activeForkMessageId) {
        if (!held)
          throw new Error("The Antigravity parent session closed. Start the side chat again.");
        cursorId = held.forks.resolveTurnEnd(input.activeForkMessageId);
      } else if (held) cursorId = held.forks.resolve(messageId, held.running);
      else if (messageId) {
        const transcript = this.newTranscript(source.externalSessionId, source.workingDirectory);
        await replayAntigravitySession(this.connection, this.sessions, source, transcript);
        cursorId = transcript.forks.resolve(messageId, false);
      }
      return this.activate(input.sessionScope, async (binding, watch) => {
        const agent = this.connection.agent();
        const mcpServers = this.mcpServers(input, binding, null);
        const { sessionId } = await this.connection.request(() =>
          agent.request(methods.agent.session.fork, {
            sessionId: source.externalSessionId,
            ...(cursorId !== undefined && { cursorId }),
            cwd: input.workingDirectory,
            mcpServers,
            _meta: antigravitySessionMeta(input.systemPrompt, mcpServers),
          }),
        );
        if (
          !sessionId.trim() ||
          sessionId === source.externalSessionId ||
          input.knownIds.has(sessionId) ||
          this.sessions.owns(sessionId)
        )
          throw new Error(
            "Antigravity did not return a distinct session. Inspect the source before retrying.",
          );
        // Antigravity omits replay on fork. Only the new child needs to be loaded.
        return this.sessions.withGate(sessionId, () =>
          this.loadSession(
            {
              ...input,
              runtimeKind: "antigravity",
              externalSessionId: sessionId,
              nativeSession: null,
            },
            binding,
            watch,
            true,
          ),
        );
      });
    });
  }

  private async loadSession(
    input: AntigravityReattachInput,
    callerBindingId: string,
    workflowsServer: WorkflowsMcpReadinessWatch | undefined,
    fork: boolean,
  ): Promise<AgentSessionSummary> {
    const entry = input.nativeSession;
    const mcpServers = this.mcpServers(
      input,
      callerBindingId,
      fork ? null : input.externalSessionId,
    );
    const systemPrompt = input.systemPrompt ?? "";
    const loadRequest: LoadSessionRequest = {
      sessionId: input.externalSessionId,
      cwd: input.workingDirectory,
      mcpServers,
      _meta: antigravitySessionMeta(systemPrompt, mcpServers),
    };
    const session = this.createSession({
      ref: {
        runnerId: input.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind: "antigravity",
        workingDirectory: input.workingDirectory,
        externalSessionId: input.externalSessionId,
      },
      sessionScope: input.sessionScope,
      systemPrompt,
      title:
        (input.sessionScope.kind === "repository" ? input.sessionScope.title : undefined) ??
        entry?.title ??
        input.externalSessionId,
      startedAt: entry?.updatedAt ?? this.connection.now(),
      callerBindingId,
      mode: input.mode,
    });
    return this.finishSetup(session, async () => {
      const agent = this.connection.agent();
      // The loading session is registered, so its replay goes to it and nothing waits.
      const { result: loaded } = await this.sessions.openNativeSession(
        () => this.connection.request(() => agent.request(methods.agent.session.load, loadRequest)),
        () => input.externalSessionId,
      );
      session.open(loaded.configOptions);
      session.finishReplay();
      await Promise.all([
        this.requireWorkflowsServer(workflowsServer),
        session.applyMode(loaded.configOptions),
      ]);
      // The session stays in setup until its saved model applies, so no update publishes it.
      await session.completeSetup(
        input.model,
        fork
          ? { admittedRoot: { ...session.ref, sessionScope: input.sessionScope } }
          : { provenance: "baseline" },
      );
    });
  }

  /**
   * Reads the history of a session that this runtime does not hold: it loads the session with no
   * MCP servers and closes it again. The caller checked the saved directory of the session.
   */
  replayHistory(
    input: AgentSessionLiveRef & {
      systemPromptContext?: SystemPromptHistoryContext | undefined;
      limit?: number | undefined;
    },
  ): Promise<AgentSessionHistoryMessage[]> {
    return this.sessions.withGate(input.externalSessionId, async () => {
      const held = this.sessions.find(input);
      if (held) return held.history(input.limit);
      // A load and close here would end the live session that another ref holds.
      this.sessions.assertNotHeldElsewhere(input);
      const transcript = this.newTranscript(input.externalSessionId, input.workingDirectory);
      await replayAntigravitySession(this.connection, this.sessions, input, transcript);
      return withSystemPromptHistoryMessage(
        `antigravity-system-prompt:${input.externalSessionId}`,
        input.systemPromptContext,
        historyTail(transcript.history, input.limit),
      );
    });
  }

  /** Stops the turn of the exact session. Other sessions continue. */
  async stopSession(ref: Pick<AgentSessionLiveRef, "externalSessionId">): Promise<void> {
    await this.sessions
      .get(ref.externalSessionId)
      ?.stop(this.options.stopDeadlineMs ?? STOP_DEADLINE_MS);
  }

  /** Closes the native session and removes it from the live state. */
  releaseSession(ref: AgentSessionLiveRef): Promise<void> {
    return this.sessions.withGate(ref.externalSessionId, async () => {
      this.sessions.assertNotHeldElsewhere(ref);
      const session = this.sessions.get(ref.externalSessionId);
      if (!session) return;
      this.sessions.drop(session);
      session.close("Antigravity released the session.");
      await this.options.publish({ snapshots: [], removedRefs: [session.ref], events: [] });
      const agent = this.connection.agent();
      await this.connection.request(() =>
        agent.request(methods.agent.session.close, { sessionId: ref.externalSessionId }),
      );
    });
  }

  /**
   * Settles every live turn after the runtime stopped or exited. It returns the terminal events,
   * and the caller publishes them before it removes the sessions.
   */
  settleRuntime(reason: string): AgentSessionTranscriptEvent[] {
    return this.sessions.values().flatMap((session) => session.settle(reason));
  }

  /** Clears all sessions of this runtime. */
  releaseRuntime(reason: string): void {
    this.connection.release();
    for (const session of this.sessions.values()) {
      this.sessions.drop(session);
      session.close(reason);
    }
  }
}
