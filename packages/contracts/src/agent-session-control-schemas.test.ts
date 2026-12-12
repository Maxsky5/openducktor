import { describe, expect, test } from "bun:test";
import { acceptedAgentUserMessageSchema } from "./agent-session-event-schemas";
import {
  agentSessionControlForkInputSchema,
  agentSessionControlResumeInputSchema,
  agentSessionControlSendInputSchema,
  agentSessionControlStartInputSchema,
  agentSessionControlSummarySchema,
  agentSessionControlUpdateModelInputSchema,
  agentSessionModelSettingsSchema,
  agentRepositorySessionStartInputSchema,
  agentWorkflowSessionStartInputSchema,
  agentWorkflowSessionForkInputSchema,
  type AgentRepositorySessionStartInput,
} from "./agent-session-control-schemas";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE_ID } from "./workspace-session-builtin-roles";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";
const workflowScope = {
  kind: "workflow" as const,
  workspaceId: "repo",
  taskId: "task-1",
  role: "build" as const,
};
const repositoryScope = { kind: "repository" as const, workspaceId: "repo" };

describe("agent session control contracts", () => {
  test("keeps completed-reply forks separate from legacy history-anchor forks", () => {
    const prepared = {
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/fork",
      sessionScope: workflowScope,
      systemPrompt: "Build the feature",
      parentExternalSessionId: "source",
    };
    expect(agentSessionControlForkInputSchema.parse(prepared)).toEqual(prepared);
    expect(
      agentSessionControlForkInputSchema.parse({ ...prepared, runtimeHistoryAnchor: "turn-1" }),
    ).toMatchObject({ runtimeHistoryAnchor: "turn-1" });
    const replyFork = {
      ...prepared,
      sourceWorkingDirectory: "/repo/source",
      forkPoint: { messageId: "reply-1" },
    };
    expect(agentSessionControlForkInputSchema.parse(replyFork)).toEqual(replyFork);
    expect(
      agentSessionControlForkInputSchema.safeParse({
        ...replyFork,
        runtimeHistoryAnchor: "turn-1",
      }).success,
    ).toBe(false);
  });

  test("workflow fork intents require an exact reply and leave model preparation to the host", () => {
    const intent = {
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/source",
      externalSessionId: "source",
      sessionScope: workflowScope,
      forkPoint: { messageId: "reply-1" },
    };
    expect(agentWorkflowSessionForkInputSchema.parse(intent)).toEqual(intent);
    for (const invalid of [
      { ...intent, forkPoint: undefined },
      { ...intent, forkPoint: { messageId: " " } },
      { ...intent, sessionScope: repositoryScope },
      { ...intent, model: { providerId: "openai", modelId: "gpt-5" } },
      { ...intent, forkPoint: { messageId: "reply-1", lastTurnId: "native-turn" } },
    ]) {
      expect(agentWorkflowSessionForkInputSchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("parses one host-owned workflow start request without a working directory", () => {
    expect(
      agentWorkflowSessionStartInputSchema.parse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "opencode",
        sessionScope: workflowScope,
        systemPrompt: "Build the feature",
        model: { providerId: "openai", modelId: "gpt-5" },
      }),
    ).toMatchObject({ sessionScope: workflowScope, runtimeKind: "opencode" });
    expect(() =>
      agentWorkflowSessionStartInputSchema.parse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "opencode",
        workingDirectory: "/repo/task",
        sessionScope: workflowScope,
        systemPrompt: "Build the feature",
        model: { providerId: "openai", modelId: "gpt-5" },
      }),
    ).toThrow();
  });

  test("rejects a workflow start when the selected model belongs to another runtime", () => {
    expect(
      agentWorkflowSessionStartInputSchema.safeParse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "opencode",
        sessionScope: workflowScope,
        systemPrompt: "Build the feature",
        model: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5",
        },
      }).success,
    ).toBe(false);
  });

  test("parses a strict normalized start command", () => {
    expect(
      agentSessionControlStartInputSchema.parse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo/task",
        sessionScope: workflowScope,
        systemPrompt: "Build the feature",
      }),
    ).toMatchObject({ runtimeKind: "codex", workingDirectory: "/repo/task" });
  });

  test("limits the public repository start command to repository scope", () => {
    expect(
      agentRepositorySessionStartInputSchema.safeParse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
        sessionScope: repositoryScope,
        systemPrompt: "Repository chat",
      }).success,
    ).toBe(true);
    expect(
      agentRepositorySessionStartInputSchema.safeParse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "opencode",
        workingDirectory: "/repo/task",
        sessionScope: workflowScope,
        systemPrompt: "Build the feature",
      }).success,
    ).toBe(false);
    const builtinRoleScope: AgentRepositorySessionStartInput["sessionScope"] = {
      ...repositoryScope,
      // @ts-expect-error A client scope has no built-in role. Only the host sets it.
      builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
    };
    expect(
      agentRepositorySessionStartInputSchema.safeParse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
        sessionScope: builtinRoleScope,
        systemPrompt: "Repository chat",
      }).success,
    ).toBe(false);
  });

  test("rejects runtime-native routing fields", () => {
    expect(() =>
      agentSessionControlStartInputSchema.parse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        runtimeId: "runtime-native",
        workingDirectory: "/repo/task",
        sessionScope: workflowScope,
        systemPrompt: "Build the feature",
      }),
    ).toThrow();
  });

  test("rejects runtime-specific policy bindings from every normalized control", () => {
    const ref = {
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/task",
      externalSessionId: "session-1",
      sessionScope: workflowScope,
    };
    const controls = [
      {
        schema: agentSessionControlStartInputSchema,
        input: {
          runnerId: ref.runnerId,
          workspaceId: ref.workspaceId,
          runtimeKind: ref.runtimeKind,
          workingDirectory: ref.workingDirectory,
          runtimePolicy: { kind: "codex" },
          sessionScope: workflowScope,
          systemPrompt: "Build the feature",
        },
      },
      {
        schema: agentSessionControlResumeInputSchema,
        input: { ...ref, runtimePolicy: { kind: "codex" } },
      },
      {
        schema: agentSessionControlForkInputSchema,
        input: {
          runnerId: ref.runnerId,
          workspaceId: ref.workspaceId,
          runtimeKind: ref.runtimeKind,
          workingDirectory: ref.workingDirectory,
          runtimePolicy: { kind: "codex" },
          sessionScope: workflowScope,
          systemPrompt: "Build the feature",
          parentExternalSessionId: "parent-1",
        },
      },
      {
        schema: agentSessionControlSendInputSchema,
        input: {
          ...ref,
          runtimePolicy: { kind: "codex" },
          parts: [{ kind: "text", text: "hello" }],
        },
      },
    ];

    for (const { schema, input } of controls) {
      expect(schema.safeParse(input).success).toBe(false);
    }
  });

  test("requires workflow scope when resuming or sending to an existing session", () => {
    const ref = {
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/task",
      externalSessionId: "session-1",
    };

    expect(() => agentSessionControlResumeInputSchema.parse(ref)).toThrow();
    expect(() =>
      agentSessionControlSendInputSchema.parse({
        ...ref,
        parts: [{ kind: "text", text: "hello" }],
      }),
    ).toThrow();
  });

  test("accepts normalized resume and send controls with workflow scope", () => {
    const ref = {
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/task",
      externalSessionId: "session-1",
      sessionScope: workflowScope,
    };
    const resumeRef = { ...ref, resumeMode: "reattach" as const };

    expect(agentSessionControlResumeInputSchema.parse(resumeRef)).toEqual(resumeRef);
    expect(
      agentSessionControlSendInputSchema.parse({
        ...ref,
        parts: [{ kind: "text", text: "hello" }],
        resolvedQuestionRequestIds: ["question-1"],
        delivery: "new_turn",
      }),
    ).toMatchObject({
      ...ref,
      resolvedQuestionRequestIds: ["question-1"],
      delivery: "new_turn",
    });
  });

  test("requires a resume mode on every resume control", () => {
    const ref = {
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "claude" as const,
      workingDirectory: "/repo/task",
      externalSessionId: "session-1",
      sessionScope: workflowScope,
    };

    expect(agentSessionControlResumeInputSchema.safeParse(ref).success).toBe(false);
    expect(
      agentSessionControlResumeInputSchema.safeParse({ ...ref, resumeMode: "detach" }).success,
    ).toBe(false);
    for (const resumeMode of ["reattach", "continue_interrupted_turn"] as const) {
      expect(agentSessionControlResumeInputSchema.safeParse({ ...ref, resumeMode }).success).toBe(
        true,
      );
    }
  });

  test("rejects send controls that combine a slash command with an attachment", () => {
    const ref = {
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "claude" as const,
      workingDirectory: "/repo/task",
      externalSessionId: "session-1",
      sessionScope: workflowScope,
      delivery: "new_turn" as const,
    };
    const slashCommand = {
      kind: "slash_command" as const,
      command: {
        id: "system:compact",
        trigger: "compact",
        title: "Compact session",
        source: "system" as const,
        hints: [],
      },
    };
    const attachment = {
      kind: "attachment" as const,
      attachment: {
        id: "attachment-1",
        path: "brief.pdf",
        name: "brief.pdf",
        kind: "pdf" as const,
        mime: "application/pdf",
      },
    };

    expect(
      agentSessionControlSendInputSchema.safeParse({ ...ref, parts: [slashCommand] }).success,
    ).toBe(true);
    expect(
      agentSessionControlSendInputSchema.safeParse({ ...ref, parts: [attachment] }).success,
    ).toBe(true);
    expect(
      agentSessionControlSendInputSchema.safeParse({
        ...ref,
        parts: [slashCommand, attachment],
      }).success,
    ).toBe(false);
  });

  test("accepts repository scope for every normalized scoped control", () => {
    const ref = {
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo",
      externalSessionId: "session-1",
      sessionScope: repositoryScope,
    };

    expect(
      agentSessionControlStartInputSchema.parse({
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        runtimeKind: ref.runtimeKind,
        workingDirectory: ref.workingDirectory,
        sessionScope: repositoryScope,
        systemPrompt: "Repository chat",
      }),
    ).toMatchObject({ sessionScope: repositoryScope });
    const resumeRef = { ...ref, resumeMode: "reattach" as const };
    expect(agentSessionControlResumeInputSchema.parse(resumeRef)).toEqual(resumeRef);
    expect(
      agentSessionControlForkInputSchema.parse({
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        runtimeKind: ref.runtimeKind,
        workingDirectory: ref.workingDirectory,
        sessionScope: repositoryScope,
        systemPrompt: "Repository chat",
        parentExternalSessionId: "parent-1",
      }),
    ).toMatchObject({ sessionScope: repositoryScope });
    expect(
      agentSessionControlSendInputSchema.parse({
        ...ref,
        parts: [{ kind: "text", text: "hello" }],
        delivery: "steer",
      }),
    ).toMatchObject({ sessionScope: repositoryScope, delivery: "steer" });
    expect(
      agentSessionControlUpdateModelInputSchema.parse({
        ...ref,
        model: null,
      }),
    ).toMatchObject({ sessionScope: repositoryScope });
  });

  test("requires task scope for workflow model persistence", () => {
    const input = {
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      model: null,
    };

    expect(agentSessionControlUpdateModelInputSchema.safeParse(input).success).toBe(false);
    expect(
      agentSessionControlUpdateModelInputSchema.parse({
        ...input,
        sessionScope: workflowScope,
      }),
    ).toMatchObject({ sessionScope: workflowScope });
  });

  test("limits live model changes to model settings", () => {
    const session = {
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      sessionScope: repositoryScope,
    };
    const settings = {
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
    };

    expect(agentSessionModelSettingsSchema.parse(settings)).toEqual(settings);
    expect(
      agentSessionControlUpdateModelInputSchema.parse({
        ...session,
        model: settings,
      }).model,
    ).toEqual(settings);
    expect(
      agentSessionControlUpdateModelInputSchema.safeParse({
        ...session,
        model: { ...settings, runtimeKind: "codex" },
      }).success,
    ).toBe(false);
    expect(
      agentSessionControlUpdateModelInputSchema.safeParse({
        ...session,
        model: { ...settings, profileId: "build" },
        runtimeKind: "claude",
      }).success,
    ).toBe(false);
  });

  test("rejects unbound scope from startable controls", () => {
    expect(
      agentSessionControlStartInputSchema.safeParse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        sessionScope: { kind: "unbound" },
        systemPrompt: "Repository chat",
      }).success,
    ).toBe(false);
  });

  test("returns runtime metadata without task ownership in control summaries", () => {
    const summary = {
      runnerId: RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      startedAt: "2026-07-16T10:00:00.000Z",
      status: "idle",
      model: {
        runtimeKind: "codex",
        providerId: "codex",
        modelId: "gpt-6",
        variant: "low",
        speed: "priority",
      },
    } as const;

    expect(agentSessionControlSummarySchema.parse(summary)).toEqual(summary);
    expect(
      agentSessionControlSummarySchema.safeParse({
        ...summary,
        sessionAssociation: workflowScope,
      }).success,
    ).toBe(false);
  });

  test("rejects missing workflow scope at the command boundary", () => {
    expect(() =>
      agentSessionControlStartInputSchema.parse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo/task",
        systemPrompt: "Build the feature",
      }),
    ).toThrow();
  });

  test("rejects native user-message payloads", () => {
    expect(() =>
      agentSessionControlSendInputSchema.parse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "opencode",
        workingDirectory: "/repo/task",
        externalSessionId: "session-1",
        sessionScope: workflowScope,
        parts: [{ kind: "text", text: "hello", nativePayload: { id: 1 } }],
      }),
    ).toThrow();
  });

  test("accepts only normalized user-message events as send results", () => {
    expect(() =>
      acceptedAgentUserMessageSchema.parse({
        type: "session_idle",
        externalSessionId: "session-1",
        timestamp: "2026-07-16T00:00:00.000Z",
      }),
    ).toThrow();
  });
});
