import type { ApprovalReplyOptions } from "../../ports/agent-session-live-adapter-port";
import {
  createClaudeRuntimeTranscriptReader,
  type ManagedClaudeTranscriptReader,
} from "./claude-transcript-reader";
import {
  createClaudeTranscriptReadOwner,
  type ClaudeTranscriptReadOwner,
} from "./claude-transcript-read-owner";
import { resolveClaudePendingApprovalOwner } from "./claude-pending-approval-owner";
import { updateClaudeSessionModel } from "./claude-session-model-update";
import {
  resumeRetainedClaudeSession,
  updateClaudeSessionTitle,
} from "./claude-session-title-update";
import { getClaudeSessionMetadata, loadClaudeSessionModel } from "./claude-session-metadata";
import { readClaudeLatestUsageLimitStop } from "./claude-usage-limit-stop";
import { requireClaudeSession, resolveClaudeQuerySession } from "./claude-agent-sdk-query-session";
import { randomUUID } from "node:crypto";
import { query } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentSessionControlUpdateTitleInput,
  type ClaudeToolCatalogInput,
} from "@openducktor/contracts";
import { mapClaudeLiveMcpStatuses } from "./claude-agent-sdk-session-mcp";
import { readClaudeToolCatalog } from "./claude-agent-sdk-tool-catalog";
import type {
  ContinueInterruptedAgentTurnInput,
  ForkAgentSessionInput,
  LoadAgentFileStatusInput,
  LoadAgentSessionDiffInput,
  LoadAgentSessionHistoryInput,
  LoadAgentSessionTodosInput,
  ReplyApprovalInput,
  ReplyQuestionInput,
  ResumeAgentSessionInput,
  SearchAgentFilesInput,
  LoadAgentRuntimeCatalogInput,
  SendAgentUserMessageInput,
  RuntimeSessionImportRequest,
  SessionRef,
  StartAgentSessionInput,
  UpdateControlledAgentSessionModelInput,
} from "@openducktor/core";
import { Effect } from "effect";
import { toHostOperationError } from "../../effect/host-errors";
import type { RuntimeSessionTarget } from "../../ports/runtime-registry-port";
import { loadClaudeHistory, loadClaudeRuntimeCatalog } from "./claude-agent-sdk-catalog";
import {
  type WorkspaceFileSearch,
  createWorkspaceFileSearch,
} from "../file-search/workspace-file-search";
import { trackClaudeFileSearchSessions } from "./claude-agent-sdk-file-search";
import {
  type ClaudeContextUsageDependencies,
  loadClaudeSessionContextUsage,
} from "./claude-agent-sdk-context-usage";
import { loadClaudeDetachedSessionContextUsage } from "./claude-agent-sdk-detached-context";
import { claudeLiveHistoryContext } from "./claude-agent-sdk-history-loader";
import { forkClaudeReply } from "./claude-agent-sdk-service-fork";
import {
  prepareClaudeApprovalReply,
  prepareClaudeQuestionReply,
} from "./claude-agent-sdk-pending-input";
import { launchClaudeServiceSession } from "./claude-agent-sdk-service-launch";
import { sendClaudeUserMessage } from "./claude-agent-sdk-session-io";
import {
  type ClaudeSessionLaunchInput,
  continuedClaudeSessionLaunch,
  forkedClaudeSessionLaunch,
  freshClaudeSessionLaunch,
  importedClaudeSessionLaunch,
  requireClaudeSessionScope,
  resumedClaudeSessionLaunch,
} from "./claude-agent-sdk-session-policy";
import { assertClaudeSessionRef } from "./claude-agent-sdk-session-shape";
import {
  checkLiveClaudeContinuationEligibility,
  checkPersistedClaudeContinuationEligibility,
  resolveFailedClaudeContinuationSession,
} from "./claude-agent-sdk-service-continuation";
import { createClaudeAgentSdkSessionStore } from "./claude-agent-sdk-session-store";
import { parseClaudeTranscriptTarget } from "./claude-agent-sdk-subagent-transcripts";
import { loadClaudeTodos } from "./claude-agent-sdk-todos";
import type {
  ClaudeAgentSdkService,
  ClaudeLiveEvent,
  ClaudeSessionContext,
  ClaudeSessionInput,
  ClaudeSessionStore,
  CreateClaudeAgentSdkServiceInput,
} from "./claude-agent-sdk-types";
import { fromPromise, fromSync, toClaudeServiceError, unsupported } from "./claude-agent-sdk-utils";

const defaultClaudeAgentSdkServiceDependencies: ClaudeContextUsageDependencies = {
  loadDetachedSessionContextUsage: (input) =>
    loadClaudeDetachedSessionContextUsage({ ...input, createQuery: query }),
};

class ClaudeAgentSdkServiceImpl implements ClaudeAgentSdkService {
  private readonly now: () => string;
  private readonly randomId: () => string;
  private readonly sessionStore: ClaudeSessionStore;
  private readonly fileSearch: WorkspaceFileSearch;
  private readonly untrackFileSearchSessions: () => void;
  private readonly historyReader: ClaudeTranscriptReadOwner;
  private readonly transcriptReader: ManagedClaudeTranscriptReader;

  constructor(
    private readonly input: CreateClaudeAgentSdkServiceInput,
    private readonly dependencies: ClaudeContextUsageDependencies,
  ) {
    this.now = input.now ?? (() => new Date().toISOString());
    this.randomId = input.randomId ?? randomUUID;
    this.transcriptReader = createClaudeRuntimeTranscriptReader(input);
    this.historyReader = createClaudeTranscriptReadOwner(this.transcriptReader);
    this.sessionStore =
      input.sessionStore ??
      createClaudeAgentSdkSessionStore({ now: this.now, ...(input.emit && { emit: input.emit }) });
    this.fileSearch = input.fileSearch ?? createWorkspaceFileSearch();
    this.untrackFileSearchSessions = trackClaudeFileSearchSessions({
      fileSearch: this.fileSearch,
      sessionStore: this.sessionStore,
    });
  }

  dispose(): Effect.Effect<void> {
    return this.historyReader.dispose().pipe(
      Effect.andThen(
        Effect.sync(() => {
          this.transcriptReader.dispose();
          this.untrackFileSearchSessions();
          this.fileSearch.dispose();
        }),
      ),
      Effect.andThen(this.input.onDispose ? this.input.onDispose() : Effect.void),
    );
  }

  startSession(
    input: StartAgentSessionInput,
    runtimeId: string,
    onSessionId: (externalSessionId: string) => void,
  ) {
    return requireClaudeSessionScope(input.sessionScope, "start Claude session").pipe(
      Effect.flatMap((scope) => {
        const launch = freshClaudeSessionLaunch(scope, this.randomId());
        onSessionId(launch.externalSessionId);
        return this.createSession(input, runtimeId, launch);
      }),
    );
  }

  resumeSession(input: ResumeAgentSessionInput, runtimeId: string) {
    return requireClaudeSessionScope(input.sessionScope, "resume Claude session").pipe(
      Effect.flatMap((scope) => {
        const existing = this.sessionStore.get(input.externalSessionId);
        if (existing) {
          return fromPromise("claudeRuntime.resumeSession", () =>
            resumeRetainedClaudeSession({
              request: input,
              runtimeId,
              scope,
              session: existing,
              sdkHelpers: this.input.sdkHelpers,
            }),
          );
        }
        return this.createSession(
          input,
          runtimeId,
          resumedClaudeSessionLaunch(scope, input.externalSessionId),
        );
      }),
    );
  }

  continueInterruptedTurn(
    input: ContinueInterruptedAgentTurnInput,
    runtimeId: string,
    onContinuationAdmission?: () => void,
  ) {
    return requireClaudeSessionScope(input.sessionScope, "continue interrupted Claude turn").pipe(
      Effect.flatMap((scope) =>
        Effect.gen({ self: this }, function* () {
          const existing = this.sessionStore.get(input.externalSessionId);
          if (existing) {
            yield* checkLiveClaudeContinuationEligibility(
              existing,
              input,
              this.now,
              this.historyReader,
            );
          } else {
            yield* checkPersistedClaudeContinuationEligibility(input, this.now, this.historyReader);
          }
          // The replacement starts a new CLI process for the same session id. Keep the
          // attached session until the replacement is created, so a failed continuation
          // leaves the user with the session they already had. A session whose stream
          // ended in the meantime has no consumer, so it is dropped instead of restored.
          return yield* this.createSession(
            input,
            runtimeId,
            continuedClaudeSessionLaunch(scope, input.externalSessionId),
            onContinuationAdmission,
          ).pipe(
            Effect.catch((cause) =>
              resolveFailedClaudeContinuationSession({
                cause,
                existing,
                externalSessionId: input.externalSessionId,
                sessionStore: this.sessionStore,
              }),
            ),
            Effect.tap(() => (existing ? this.sessionStore.settle(existing) : Effect.void)),
          );
        }),
      ),
    );
  }

  forkSession(
    input: ForkAgentSessionInput,
    runtimeId: string,
    onSessionId: (externalSessionId: string) => void,
  ) {
    const attach = (launch: ClaudeSessionLaunchInput) => {
      onSessionId(launch.externalSessionId);
      return this.createSession(input, runtimeId, launch);
    };
    return requireClaudeSessionScope(input.sessionScope, "fork Claude session").pipe(
      Effect.flatMap((scope) => {
        const forkPoint = input.forkPoint;
        if (!forkPoint && !input.activeForkMessageId) {
          return attach(
            forkedClaudeSessionLaunch(scope, this.randomId(), input.parentExternalSessionId),
          );
        }
        const forkInput: Parameters<typeof forkClaudeReply>[0] = {
          input,
          scope,
          sessionStore: this.sessionStore,
          historyReader: this.historyReader,
          now: this.now,
          attach,
        };
        if (this.input.sdkHelpers) {
          forkInput.sdkHelpers = this.input.sdkHelpers;
        }
        return forkClaudeReply(forkInput);
      }),
    );
  }

  releaseSession(input: SessionRef) {
    return Effect.gen({ self: this }, function* () {
      const session = this.sessionStore.getForCleanup(input.externalSessionId);
      if (!session) {
        return;
      }
      yield* Effect.try({
        try: () => assertClaudeSessionRef(session, input, "release"),
        catch: (cause) => toHostOperationError(cause, "claudeRuntime.releaseSession"),
      });
      yield* this.sessionStore.settle(session);
    }).pipe(Effect.withSpan("claudeRuntime.releaseSession"));
  }

  loadRuntimeCatalog(input: LoadAgentRuntimeCatalogInput) {
    return fromPromise("claudeRuntime.loadRuntimeCatalog", () =>
      loadClaudeRuntimeCatalog(
        input,
        this.input.processEnv,
        this.input.claudeExecutablePath,
        query,
        {
          profileArguments: this.input.profileArguments,
          redact: this.input.redact,
          profileLabel: this.input.profileLabel,
          loginFolder: this.input.loginFolder,
        },
      ),
    );
  }
  loadToolCatalog(input: ClaudeToolCatalogInput) {
    return readClaudeToolCatalog(input, this.input);
  }
  searchFiles(input: SearchAgentFilesInput) {
    return fromPromise("claudeRuntime.searchFiles", () => this.fileSearch.search(input));
  }
  resolveSessionParent(input: SessionRef) {
    return fromPromise("claudeRuntime.resolveSessionParent", async () => {
      const target = parseClaudeTranscriptTarget(input.externalSessionId);
      return target.subpath ? target.sessionId : null;
    });
  }
  loadSessionHistory(input: LoadAgentSessionHistoryInput) {
    const { session } = resolveClaudeQuerySession(this.sessionStore, input);
    const liveContext = session
      ? claudeLiveHistoryContext(session, input.externalSessionId)
      : undefined;
    const readOptions: Parameters<typeof loadClaudeHistory>[3] = { reader: this.historyReader };
    if (this.input.redact) {
      readOptions.redact = this.input.redact;
    }
    return loadClaudeHistory(input, this.now, liveContext, readOptions).pipe(
      Effect.mapError((cause) => toClaudeServiceError("claudeRuntime.loadSessionHistory", cause)),
    );
  }
  loadSessionTodos(input: LoadAgentSessionTodosInput) {
    const { target, session } = resolveClaudeQuerySession(this.sessionStore, input);
    if (session && !target.subpath) return Effect.succeed([...session.todosById.values()]);
    return loadClaudeTodos(input, { reader: this.historyReader }).pipe(
      Effect.mapError((cause) => toClaudeServiceError("claudeRuntime.loadSessionTodos", cause)),
    );
  }
  loadSessionMcpServers(input: SessionRef) {
    const { session } = resolveClaudeQuerySession(this.sessionStore, input);
    if (!session) return Effect.succeed({ availability: "not_live" as const });
    return fromPromise("claudeRuntime.loadSessionMcpServers", async () =>
      mapClaudeLiveMcpStatuses(await session.query.mcpServerStatus()),
    );
  }
  readLatestUsageLimitStop(input: SessionRef) {
    return readClaudeLatestUsageLimitStop(input, this.historyReader, this.input.processEnv);
  }

  loadSessionContextUsage(input: LoadAgentSessionHistoryInput) {
    return loadClaudeSessionContextUsage({
      input,
      serviceInput: this.input,
      dependencies: this.dependencies,
      sessionStore: this.sessionStore,
    });
  }

  inspectSessionForImport(request: RuntimeSessionImportRequest, runtimeId: string) {
    const { externalSessionId } = request;
    return Effect.gen({ self: this }, function* () {
      const metadata = yield* fromPromise("claudeRuntime.getSessionMetadata", () =>
        getClaudeSessionMetadata(request, this.input.sdkHelpers),
      );
      const selectedModel = yield* loadClaudeSessionModel(request, this.historyReader).pipe(
        Effect.mapError((cause) => toClaudeServiceError("claudeRuntime.readSessionModel", cause)),
      );
      const input: ClaudeSessionInput = {
        ...request,
        runtimeKind: "claude",
        runtimePolicy: { kind: "claude" },
        systemPrompt: "",
      };
      // Like a stored session resume, start the live session with the model and its effort.
      if (selectedModel) input.model = selectedModel;
      return {
        metadata,
        selectedModel,
        // The user can reopen the saved session before this attach. It then has a process.
        attach: Effect.suspend(() =>
          this.sessionStore.get(externalSessionId)
            ? this.resumeSession({ ...input, externalSessionId }, runtimeId)
            : this.createSession(input, runtimeId, importedClaudeSessionLaunch(externalSessionId)),
        ),
      };
    });
  }

  updateSessionModel(input: UpdateControlledAgentSessionModelInput, runtimeId: string) {
    return updateClaudeSessionModel(input, {
      sessionStore: this.sessionStore,
      attach: (request, launch) => this.createSession(request, runtimeId, launch),
    });
  }

  updateSessionTitle(input: AgentSessionControlUpdateTitleInput) {
    return updateClaudeSessionTitle(input, {
      sessionStore: this.sessionStore,
      sdkHelpers: this.input.sdkHelpers,
    });
  }

  sendUserMessage(
    input: SendAgentUserMessageInput,
    _runtimeId: string,
    options?: Parameters<ClaudeAgentSdkService["sendUserMessage"]>[2],
  ) {
    return Effect.gen({ self: this }, function* () {
      const session = yield* fromSync("claudeRuntime.sendUserMessage", () => {
        const retained = requireClaudeSession(this.sessionStore, input.externalSessionId);
        assertClaudeSessionRef(retained, input, "send message");
        return retained;
      });
      return yield* fromPromise("claudeRuntime.sendUserMessage", () =>
        sendClaudeUserMessage({
          messageInput: input,
          session,
          now: this.now,
          randomId: this.randomId,
          emit: this.emit.bind(this),
          onSent: options?.onSent,
          assertCurrent: options?.assertCurrent,
          hidden: options?.hidden,
        }),
      );
    });
  }

  resolvePendingApproval(input: Parameters<ClaudeAgentSdkService["resolvePendingApproval"]>[0]) {
    return fromPromise("claudeRuntime.resolvePendingApproval", async () =>
      resolveClaudePendingApprovalOwner(this.sessionStore, input),
    );
  }

  prepareApprovalReply(
    input: ReplyApprovalInput,
    denialSource?: ApprovalReplyOptions["denialSource"],
  ) {
    return fromPromise("claudeRuntime.prepareApprovalReply", async () => {
      const target = parseClaudeTranscriptTarget(input.externalSessionId);
      const session = requireClaudeSession(this.sessionStore, target.sessionId);
      assertClaudeSessionRef(
        session,
        { ...input, externalSessionId: session.externalSessionId },
        "reply to approval",
      );
      return prepareClaudeApprovalReply({ denialSource, input, now: this.now, session });
    });
  }

  prepareQuestionReply(input: ReplyQuestionInput) {
    return fromPromise("claudeRuntime.prepareQuestionReply", async () => {
      const target = parseClaudeTranscriptTarget(input.externalSessionId);
      const session = requireClaudeSession(this.sessionStore, target.sessionId);
      assertClaudeSessionRef(
        session,
        { ...input, externalSessionId: session.externalSessionId },
        "reply to question",
      );
      return prepareClaudeQuestionReply({
        input,
        now: this.now,
        session,
      });
    });
  }

  stopSession(input: RuntimeSessionTarget) {
    return this.sessionStore.stopSession(input);
  }

  probeSessionStatus(input: RuntimeSessionTarget) {
    return this.sessionStore.probeSessionStatus(input);
  }

  loadSessionDiff(_input: LoadAgentSessionDiffInput) {
    return fromPromise("claudeRuntime.loadSessionDiff", async () => unsupported("session diff"));
  }

  loadFileStatus(_input: LoadAgentFileStatusInput) {
    return fromPromise("claudeRuntime.loadFileStatus", async () => unsupported("file status"));
  }

  stopSessionsForRuntime(runtimeId: string) {
    return this.sessionStore.stopSessionsForRuntime(runtimeId);
  }

  private createSession(
    input: ClaudeSessionInput,
    runtimeId: string,
    sessionInput: ClaudeSessionLaunchInput,
    onContinuationAdmission?: () => void,
  ) {
    const launchInput: Parameters<typeof launchClaudeServiceSession>[0] = {
      serviceInput: this.input,
      fileSearch: this.fileSearch,
      historyReader: this.historyReader,
      sessionStore: this.sessionStore,
      now: this.now,
      randomId: this.randomId,
      emit: this.emit.bind(this),
      input,
      runtimeId,
      sessionInput,
    };
    if (onContinuationAdmission) {
      launchInput.onContinuationAdmission = onContinuationAdmission;
    }
    return launchClaudeServiceSession(launchInput);
  }

  private emit(session: ClaudeSessionContext, event: ClaudeLiveEvent): void {
    this.input.emit?.(session, event);
  }
}

export const createClaudeAgentSdkService = (
  input: CreateClaudeAgentSdkServiceInput,
  dependencies: ClaudeContextUsageDependencies = defaultClaudeAgentSdkServiceDependencies,
): ClaudeAgentSdkService => new ClaudeAgentSdkServiceImpl(input, dependencies);

export type { ClaudeAgentSdkService, CreateClaudeAgentSdkServiceInput };
