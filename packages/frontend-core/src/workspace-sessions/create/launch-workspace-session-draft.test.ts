import { sessionCommentOwnerKey } from "../../drafts/inline-comment-draft-store";
import { describe, expect, test } from "bun:test";
import type {
  SessionStartupProgressEvent,
  StartupInstruction,
  WorkspaceSession,
  WorkspaceSessionLaunchRequest,
  WorkspaceSessionLaunchResult,
} from "@openducktor/contracts";
import { draftToSerializedText } from "../../drafts/agent-chat-composer-message-parts";
import { createAgentSessionsStore } from "../../sessions/agent-sessions-store";
import { findDraftStartupAttempt } from "../../sessions/startup/startup-navigation";
import { createStartupLiveSourceFake } from "../../test-support/startup-live-source-fake";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import {
  launchWorkspaceSessionDraft,
  submitWorkspaceSessionDraft,
} from "./launch-workspace-session-draft";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { workspaceSessionRecord } from "../../test-support/workspace-session-fixtures";

const WORKSPACE_ID = "ws-1";
const REPO_PATH = "/repo";

const CHECKOUT = { runnerId: TEST_RUNNER_ID, workspaceId: WORKSPACE_ID };

const savedRecord = (overrides: Partial<WorkspaceSession> = {}): WorkspaceSession =>
  workspaceSessionRecord("saved-1", {
    externalSessionId: "native-1",
    executionTarget: { kind: "local_repo_root", workingDirectory: REPO_PATH },
    selectedModel: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
    generatedTitle: "Session title",
    targetBranch: { remote: "origin", branch: "main" },
    ...overrides,
  });

const launchRequest = (draftId: string): WorkspaceSessionLaunchRequest => ({
  runnerId: TEST_RUNNER_ID,
  workspaceId: WORKSPACE_ID,
  draftId,
  runtimeKind: "codex",
  selectedModel: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
  customAgentRoleId: null,
  targetBranch: { remote: "origin", branch: "main" },
  location: "local_repo_root",
  parts: [{ kind: "text", text: "Hello world" }],
});

const composerWithText = (text: string) => ({
  segments: [{ id: "t1", kind: "text" as const, text }],
  attachments: [],
});

const runtimeSession = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "native-1",
  runtimeKind: "codex" as const,
  workingDirectory: REPO_PATH,
  startedAt: "2026-10-27T00:00:00.000Z",
  status: "idle" as const,
};

describe("launchWorkspaceSessionDraft", () => {
  test("completes launch, retires draft, and notifies saved and bound callbacks", async () => {
    const record = savedRecord();
    let live!: ReturnType<typeof createStartupLiveSourceFake>;
    const connection = createTestClientConnection({
      client: {
        workspaceSessionLaunch: async (request): Promise<WorkspaceSessionLaunchResult> => ({
          workspaceId: WORKSPACE_ID,
          status: "completed",
          sessionId: record.id,
          record,
          session: runtimeSession,
          startupProgress: request.startup
            ? live.prepared({
                context: request.startup,
                workspaceId: WORKSPACE_ID,
                scope: { kind: "workspace", sessionId: record.id, draftId: request.draftId },
                ownership: {
                  state: "saved",
                  target: { kind: "workspace", record, runtimeSession },
                },
              })
            : undefined,
        }),
      },
    });
    live = createStartupLiveSourceFake(connection.queryClient);

    const draft = connection.drafts.newWorkspaceSessions.createDraft(WORKSPACE_ID);
    const submittedComposer = composerWithText("Hello world");
    connection.drafts.newWorkspaceSessions.updateComposer(draft.id, submittedComposer);
    const savedRecords: string[] = [];
    const boundRecords: string[] = [];

    const outcome = await launchWorkspaceSessionDraft({
      connection,
      sessions: createAgentSessionsStore(),
      checkout: CHECKOUT,
      draftId: draft.id,
      submittedComposer,
      request: launchRequest(draft.id),
      onSavedRecord: (saved) => savedRecords.push(saved.id),
      onBoundRecord: (bound) => boundRecords.push(bound.id),
    });

    expect(outcome.error).toBeNull();
    expect(connection.drafts.newWorkspaceSessions.getDraft(draft.id)).toBeNull();
    expect(savedRecords).toEqual([record.id]);
    expect(boundRecords).toEqual([record.id]);
  });

  test("a discarded draft does not start", async () => {
    const requests: WorkspaceSessionLaunchRequest[] = [];
    const connection = createTestClientConnection({
      client: {
        workspaceSessionLaunch: async (request): Promise<WorkspaceSessionLaunchResult> => {
          requests.push(request);
          throw new Error("The launch must not run.");
        },
      },
    });

    const outcome = await launchWorkspaceSessionDraft({
      connection,
      sessions: createAgentSessionsStore(),
      checkout: CHECKOUT,
      draftId: "discarded",
      submittedComposer: composerWithText("Hello world"),
      request: launchRequest("discarded"),
      isDraftAlive: () => false,
    });

    expect(outcome.error?.message).toBe("This draft was discarded before the session started.");
    expect(requests).toEqual([]);
  });

  test("pre-save failure keeps draft editable with Edit choices and Retry actions", async () => {
    let calls = 0;
    const record = savedRecord();
    let live!: ReturnType<typeof createStartupLiveSourceFake>;
    const connection = createTestClientConnection({
      client: {
        workspaceSessionLaunch: async (request): Promise<WorkspaceSessionLaunchResult> => {
          calls += 1;
          if (calls === 1) {
            return {
              workspaceId: WORKSPACE_ID,
              status: "failed",
              failure: { message: "Branch already exists.", cleanupErrors: [] },
              startupProgress: request.startup
                ? {
                    hostInstanceId: "host-1",
                    revision: 1,
                    workspaceId: WORKSPACE_ID,
                    context: request.startup,
                    scope: { kind: "workspace", draftId: request.draftId },
                    ownership: { state: "not_saved" },
                    phase: "failed",
                    steps: [
                      { id: "prepare", label: "Start session", state: "not_run", details: [] },
                    ],
                  }
                : undefined,
            };
          }
          return {
            workspaceId: WORKSPACE_ID,
            status: "completed",
            sessionId: record.id,
            record,
            session: runtimeSession,
            startupProgress: request.startup
              ? live.prepared({
                  context: request.startup,
                  workspaceId: WORKSPACE_ID,
                  scope: { kind: "workspace", sessionId: record.id, draftId: request.draftId },
                  ownership: {
                    state: "saved",
                    target: { kind: "workspace", record, runtimeSession },
                  },
                })
              : undefined,
          };
        },
      },
    });
    live = createStartupLiveSourceFake(connection.queryClient);

    const draft = connection.drafts.newWorkspaceSessions.createDraft(WORKSPACE_ID);
    const submittedComposer = composerWithText("Hello world");
    connection.drafts.newWorkspaceSessions.updateComposer(draft.id, submittedComposer);
    const preSaveErrors: string[] = [];

    const first = await launchWorkspaceSessionDraft({
      connection,
      sessions: createAgentSessionsStore(),
      checkout: CHECKOUT,
      draftId: draft.id,
      submittedComposer,
      request: launchRequest(draft.id),
      onPreSaveError: (error) => preSaveErrors.push(error.message),
    });

    expect(first.error?.message).toBe("Branch already exists.");
    expect(preSaveErrors).toEqual(["Branch already exists."]);
    expect(connection.startupAttempts.getAttempt(first.startupAttemptId)?.error).toBe(
      "Branch already exists.",
    );
    expect(connection.drafts.newWorkspaceSessions.getDraft(draft.id)?.lifecycle).toBe("retained");
    expect(connection.drafts.newWorkspaceSessions.isStarting(draft.id)).toBe(false);
    expect(findDraftStartupAttempt(connection.startupAttempts.getSnapshot(), draft.id)?.id).toBe(
      first.startupAttemptId,
    );

    const actions = connection.startupAttempts.getAttempt(first.startupAttemptId)?.recoveryActions;
    expect(actions?.map((a) => a.kind)).toEqual(["edit_choices", "retry"]);

    const retryAction = actions?.find((a) => a.kind === "retry");
    await retryAction?.run();
    expect(calls).toBe(2);
    expect(connection.drafts.newWorkspaceSessions.getDraft(draft.id)).toBeNull();
  });

  test("post-save send failure retires draft and puts the unsent text before the text that the user wrote meanwhile", async () => {
    const record = savedRecord();
    let live!: ReturnType<typeof createStartupLiveSourceFake>;
    const connection = createTestClientConnection({
      client: {
        workspaceSessionLaunch: async (request): Promise<WorkspaceSessionLaunchResult> => ({
          workspaceId: WORKSPACE_ID,
          status: "failed",
          sessionId: record.id,
          record,
          session: runtimeSession,
          unsentInstruction: request.parts,
          failure: { message: "Initial send rejected.", cleanupErrors: [] },
          startupProgress: request.startup
            ? {
                ...live.prepared({
                  context: request.startup,
                  workspaceId: WORKSPACE_ID,
                  scope: { kind: "workspace", sessionId: record.id, draftId: request.draftId },
                  ownership: {
                    state: "saved",
                    target: { kind: "workspace", record, runtimeSession },
                  },
                }),
                phase: "failed",
                instruction: { state: "not_sent" },
              }
            : undefined,
        }),
      },
    });
    live = createStartupLiveSourceFake(connection.queryClient);

    const draft = connection.drafts.newWorkspaceSessions.createDraft(WORKSPACE_ID);
    const submittedComposer = composerWithText("Preserve me");
    connection.drafts.newWorkspaceSessions.updateComposer(draft.id, submittedComposer);

    // The host gives the session another ID, and the user writes under the ID of the draft.
    const startDraft = { workspaceId: WORKSPACE_ID, workspaceSessionId: draft.id };
    connection.drafts.chat.set(startDraft, null, {
      segments: [{ id: "t2", kind: "text", text: "And then" }],
      attachments: [],
    });
    await launchWorkspaceSessionDraft({
      connection,
      sessions: createAgentSessionsStore(),
      checkout: CHECKOUT,
      draftId: draft.id,
      submittedComposer,
      request: launchRequest(draft.id),
    });

    expect(connection.drafts.newWorkspaceSessions.getDraft(draft.id)).toBeNull();
    const preserved = connection.drafts.chat.hydrate(
      { workspaceId: WORKSPACE_ID, workspaceSessionId: record.id },
      null,
    );
    expect(draftToSerializedText(preserved)).toBe("Preserve me\n\nAnd then");
    // A draft view that still shows has the same text, and its close adds nothing.
    expect(connection.drafts.chat.hydrate(startDraft, null)).toBe(preserved);
  });

  test("post-save unbound failure installs Retry session preparation and binds on repair", async () => {
    const unbound = savedRecord({ externalSessionId: null });
    const bound = savedRecord({ externalSessionId: "native-1" });
    let live!: ReturnType<typeof createStartupLiveSourceFake>;
    const connection = createTestClientConnection({
      client: {
        workspaceSessionLaunch: async (request): Promise<WorkspaceSessionLaunchResult> => ({
          workspaceId: WORKSPACE_ID,
          status: "failed",
          sessionId: unbound.id,
          record: unbound,
          unsentInstruction: request.parts,
          failure: { message: "Runtime unavailable.", cleanupErrors: [] },
        }),
        workspaceSessionStart: async (request) => ({
          session: bound,
          runtimeSession,
          startupProgress: request.startup
            ? live.prepared({
                context: request.startup,
                workspaceId: WORKSPACE_ID,
                scope: { kind: "workspace", sessionId: bound.id },
                ownership: {
                  state: "saved",
                  target: { kind: "workspace", record: bound, runtimeSession },
                },
              })
            : undefined,
        }),
      },
    });
    live = createStartupLiveSourceFake(connection.queryClient);

    const draft = connection.drafts.newWorkspaceSessions.createDraft(WORKSPACE_ID);
    const submittedComposer = composerWithText("Retry bind");
    connection.drafts.newWorkspaceSessions.updateComposer(draft.id, submittedComposer);

    const outcome = await launchWorkspaceSessionDraft({
      connection,
      sessions: createAgentSessionsStore(),
      checkout: CHECKOUT,
      draftId: draft.id,
      submittedComposer,
      request: launchRequest(draft.id),
    });

    const repairAction = connection.startupAttempts
      .getAttempt(outcome.startupAttemptId)
      ?.recoveryActions?.find((a) => a.kind === "repair");
    expect(repairAction).toBeDefined();

    await repairAction?.run();
    const repairedAttempt = connection.startupAttempts.getAttempt(outcome.startupAttemptId);
    expect(repairedAttempt?.status.phase).toBe("ready");
    expect(repairedAttempt?.ownership.state).toBe("saved");
    if (
      repairedAttempt?.ownership.state === "saved" &&
      repairedAttempt.ownership.target.kind === "workspace"
    ) {
      expect(repairedAttempt.ownership.target.record.externalSessionId).toBe("native-1");
    }
  });

  test("discarding a failed draft releases its unsaved startup attempt", async () => {
    const connection = createTestClientConnection({
      client: {
        workspaceSessionLaunch: async (): Promise<WorkspaceSessionLaunchResult> => ({
          workspaceId: WORKSPACE_ID,
          status: "failed",
          failure: { message: "Worktree failed.", cleanupErrors: [] },
        }),
      },
    });
    const draft = connection.drafts.newWorkspaceSessions.createDraft(WORKSPACE_ID);
    const submittedComposer = composerWithText("Will discard");
    connection.drafts.newWorkspaceSessions.updateComposer(draft.id, submittedComposer);

    const outcome = await launchWorkspaceSessionDraft({
      connection,
      sessions: createAgentSessionsStore(),
      checkout: CHECKOUT,
      draftId: draft.id,
      submittedComposer,
      request: launchRequest(draft.id),
    });
    expect(connection.startupAttempts.getAttempt(outcome.startupAttemptId)).not.toBeNull();

    expect(connection.drafts.newWorkspaceSessions.discard(draft.id)).toBe(true);
    expect(connection.startupAttempts.getAttempt(outcome.startupAttemptId)).toBeNull();
  });

  test.each([
    { state: "accepted", shouldRestore: false },
    { state: "queued", shouldRestore: false },
    { state: "submitting", shouldRestore: false },
    { state: "unknown", shouldRestore: false },
    { state: "not_sent", shouldRestore: true },
  ] satisfies Array<{ state: StartupInstruction["state"]; shouldRestore: boolean }>)(
    "lost launch reply after instruction state $state restores draft=$shouldRestore",
    async ({ state, shouldRestore }) => {
      const record = savedRecord();
      let emitProgress: ((event: SessionStartupProgressEvent) => void) | null = null;
      const connection = createTestClientConnection({
        host: createTestHostConnection({
          subscribeStartupProgress: async (onEvent) => {
            emitProgress = (event) => onEvent(event);
            return () => {
              emitProgress = null;
            };
          },
          client: {
            workspaceSessionLaunch: async (request): Promise<WorkspaceSessionLaunchResult> => {
              if (request.startup && emitProgress) {
                emitProgress({
                  channel: "openducktor://session-startup-progress",
                  payload: {
                    context: request.startup,
                    hostInstanceId: "host-1",
                    revision: 1,
                    workspaceId: WORKSPACE_ID,
                    scope: { kind: "workspace", sessionId: record.id, draftId: request.draftId },
                    phase: state === "not_sent" ? "failed" : "running",
                    steps: [],
                    ownership: {
                      state: "saved",
                      target: { kind: "workspace", record, runtimeSession },
                    },
                    instruction: { state },
                  },
                });
              }
              throw new Error("Connection lost before launch reply arrived.");
            },
          },
        }),
      });

      const draft = connection.drafts.newWorkspaceSessions.createDraft(WORKSPACE_ID);
      createStartupLiveSourceFake(connection.queryClient);
      const submittedComposer = composerWithText("Only once");
      connection.drafts.newWorkspaceSessions.updateComposer(draft.id, submittedComposer);

      const outcome = await launchWorkspaceSessionDraft({
        connection,
        sessions: createAgentSessionsStore(),
        checkout: CHECKOUT,
        draftId: draft.id,
        submittedComposer,
        request: launchRequest(draft.id),
      });

      expect(outcome.error?.message).toBe("Connection lost before launch reply arrived.");
      const restored = connection.drafts.chat.hydrate(
        { workspaceId: WORKSPACE_ID, workspaceSessionId: record.id },
        null,
      );
      expect(draftToSerializedText(restored)).toBe(shouldRestore ? "Only once" : "");
    },
  );
});

describe("submitWorkspaceSessionDraft", () => {
  const submitTyped = async (
    text: string,
    goals: Parameters<typeof submitWorkspaceSessionDraft>[0]["goals"],
  ) => {
    const requests: WorkspaceSessionLaunchRequest[] = [];
    const record = savedRecord();
    const connection = createTestClientConnection({
      client: {
        workspaceSessionLaunch: async (request): Promise<WorkspaceSessionLaunchResult> => {
          requests.push(request);
          return {
            workspaceId: WORKSPACE_ID,
            status: "completed",
            sessionId: record.id,
            record,
            session: runtimeSession,
          };
        },
      },
    });
    createStartupLiveSourceFake(connection.queryClient);
    const draft = connection.drafts.newWorkspaceSessions.createDraft(WORKSPACE_ID);
    const submittedComposer = composerWithText(text);
    connection.drafts.newWorkspaceSessions.updateComposer(draft.id, submittedComposer);
    const submission = submitWorkspaceSessionDraft({
      connection,
      sessions: createAgentSessionsStore(),
      checkout: CHECKOUT,
      draftId: draft.id,
      submittedComposer,
      reusablePrompts: [],
      modelDescriptor: null,
      supportsAttachments: false,
      goals,
      sessionMentionScope: null,
      buildLaunchRequest: ({ draftId, parts }) => ({ ...launchRequest(draftId), parts }),
    });
    return { submission, requests };
  };

  test("starts the session with the goal of a typed /goal first message", async () => {
    const { submission, requests } = await submitTyped("/goal Ship the feature", {
      available: true,
    });
    await submission;

    expect(requests[0]?.parts).toMatchObject([
      { kind: "slash_command", command: { id: "system:goal" } },
      { kind: "text", text: "Ship the feature" },
    ]);
  });

  test("refuses /goal before launch when the runtime has no goals", async () => {
    const { submission, requests } = await submitTyped("/goal Ship the feature", {
      available: false,
      reason: "Goals need Codex 0.166.0 or later.",
    });

    await expect(submission).rejects.toThrow("Goals need Codex 0.166.0 or later.");
    expect(requests).toEqual([]);
  });
});

describe("submitWorkspaceSessionDraft with session panels", () => {
  test("reserves the draft ID, names the comments that it sends, and shows only the text of the user", async () => {
    const requests: WorkspaceSessionLaunchRequest[] = [];
    const connection = createTestClientConnection({
      client: {
        workspaceSessionLaunch: async (request): Promise<WorkspaceSessionLaunchResult> => {
          requests.push(request);
          throw new Error("Git could not create the worktree.");
        },
      },
    });
    createStartupLiveSourceFake(connection.queryClient);
    const draft = connection.drafts.newWorkspaceSessions.createDraft(WORKSPACE_ID);
    const submittedComposer = composerWithText("Fix this");
    connection.drafts.newWorkspaceSessions.updateComposer(draft.id, submittedComposer);
    const commentOwner = sessionCommentOwnerKey({
      workspaceId: WORKSPACE_ID,
      sessionId: draft.id,
    });
    const comments = connection.drafts.inlineComments.getState();
    const addComment = (text: string) =>
      comments.addDraft(commentOwner, {
        filePath: "README.md",
        diffScope: "uncommitted",
        startLine: 1,
        endLine: 1,
        side: "new",
        text,
        codeContext: [],
      });
    const sentCommentId = addComment("Rename this");
    comments.beginSubmittingDrafts(commentOwner, comments.getPendingDrafts(commentOwner));
    addComment("Written after the send");
    await submitWorkspaceSessionDraft({
      connection,
      sessions: createAgentSessionsStore(),
      checkout: CHECKOUT,
      draftId: draft.id,
      submittedComposer,
      messageComposer: composerWithText("Fix this\n\n## Git Diff Comments"),
      reserveSessionId: true,
      reusablePrompts: [],
      modelDescriptor: null,
      supportsAttachments: false,
      goals: null,
      sessionMentionScope: null,
      buildLaunchRequest: ({ draftId, parts, reservation }) => ({
        ...launchRequest(draftId),
        parts,
        ...reservation,
      }),
    });

    expect(requests).toMatchObject([
      {
        draftId: draft.id,
        sessionId: draft.id,
        firstMessageComments: [{ id: sentCommentId, text: "Rename this" }],
        parts: [{ kind: "text", text: "Fix this\n\n## Git Diff Comments" }],
      },
    ]);
    const attempt = findDraftStartupAttempt(connection.startupAttempts.getSnapshot(), draft.id);
    expect(attempt?.label).toBe("Fix this");
    expect(attempt?.submittedComposer).toEqual(submittedComposer);
  });
});

describe("submitWorkspaceSessionDraft without a draft check", () => {
  test("starts a chat whose draft the caller keeps, with the parts that it decorates", async () => {
    const requests: WorkspaceSessionLaunchRequest[] = [];
    const record = savedRecord();
    const connection = createTestClientConnection({
      client: {
        workspaceSessionLaunch: async (request): Promise<WorkspaceSessionLaunchResult> => {
          requests.push(request);
          return {
            workspaceId: WORKSPACE_ID,
            status: "completed",
            sessionId: record.id,
            record,
            session: runtimeSession,
          };
        },
      },
    });
    createStartupLiveSourceFake(connection.queryClient);
    const saved: string[] = [];

    const outcome = await submitWorkspaceSessionDraft({
      connection,
      sessions: createAgentSessionsStore(),
      checkout: CHECKOUT,
      draftId: "editor-chat-1",
      submittedComposer: composerWithText("Add a QA state"),
      reusablePrompts: [],
      modelDescriptor: null,
      supportsAttachments: false,
      goals: null,
      sessionMentionScope: null,
      buildLaunchRequest: ({ draftId, parts }) => ({ ...launchRequest(draftId), parts }),
      decorateParts: (parts) => [...parts, { kind: "text", text: "<open workflow>" }],
      onSavedRecord: (savedSession) => saved.push(savedSession.id),
    });

    expect(outcome?.error).toBeNull();
    expect(requests.map(({ draftId, parts }) => ({ draftId, parts }))).toEqual([
      {
        draftId: "editor-chat-1",
        parts: [
          { kind: "text", text: "Add a QA state" },
          { kind: "text", text: "<open workflow>" },
        ],
      },
    ]);
    expect(saved).toEqual(["saved-1"]);
  });
});
