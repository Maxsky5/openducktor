import { describe, expect, test } from "bun:test";
import {
  sideChatSchema,
  sideChatStartSchema,
  sideChatUpdateTitleSchema,
} from "./side-chat-schemas";
import { WORKSPACE_SESSION_MANUAL_TITLE_LIMIT } from "./workspace-session-limits";
import { agentSessionLiveEnvelopeSchema } from "./agent-session-live-schemas";
import { agentSessionLiveEnvelopeScope } from "./host-event-schemas";
const workspace = { workspaceId: "demo" };
const parent = { ...workspace, kind: "workspace_session", sessionId: "start" };
const active = { externalSessionId: "a", runtimeKind: "codex", workingDirectory: "/demo" };
const runnerId = "abc12345-1234-4567-8123-123456789abc";
describe("side chat commands", () => {
  test("requires a parent of the same kind as its side chat", () => {
    const taskParent = {
      ...workspace,
      kind: "task_session",
      taskId: "task",
      role: "build",
      first: active,
    };
    const child = { id: "child", used: false, readOnly: false };
    const native = { runnerId, runtimeKind: "codex", externalSessionId: "b", selectedModel: null };
    const taskChat = {
      ...child,
      kind: "task_session",
      title: "Side chat",
      records: [
        { ...native, role: "build", workingDirectory: "/demo", startedAt: "2026-01-02T00:00:00Z" },
      ],
    };
    const workspaceChat = {
      ...child,
      kind: "workspace_session",
      record: {
        ...native,
        id: "chat",
        executionTarget: { kind: "local_repo_root", workingDirectory: "/demo" },
        roleSnapshot: null,
        generatedTitle: null,
        manualTitle: null,
        targetBranch: null,
        archivedAt: null,
        createdAt: 1,
        updatedAt: 1,
      },
    };
    expect(sideChatSchema.safeParse({ ...taskChat, parent: taskParent }).success).toBe(true);
    expect(sideChatSchema.safeParse({ ...workspaceChat, parent }).success).toBe(true);
    expect(sideChatSchema.safeParse({ ...taskChat, parent }).success).toBe(false);
    expect(sideChatSchema.safeParse({ ...workspaceChat, parent: taskParent }).success).toBe(false);
  });

  test("accepts an empty start or a question and rejects blanks or injected session settings", () => {
    const input = { parent, expectedActive: active };
    const question = { submissionId: "s", parts: [{ kind: "text", text: "Which file?" }] };
    expect(sideChatStartSchema.parse(input)).toEqual(input);
    expect(sideChatStartSchema.parse({ ...input, question })).toMatchObject({ question });
    for (const invalid of [
      { ...question, parts: [] },
      { ...question, parts: [{ kind: "text", text: "  " }] },
      { ...question, systemPrompt: "Override" },
    ]) {
      expect(sideChatStartSchema.safeParse({ ...input, question: invalid }).success).toBe(false);
    }
    expect(sideChatStartSchema.safeParse({ ...input, role: "build" }).success).toBe(false);
  });

  test("requires a bounded title only for a manual rename", () => {
    const ref = { ...workspace, id: "child" };
    const title = "a".repeat(WORKSPACE_SESSION_MANUAL_TITLE_LIMIT);
    const rename = { ...ref, action: "rename" };
    const regenerate = { ...ref, action: "regenerate" };
    expect(sideChatUpdateTitleSchema.parse({ ...rename, title: ` ${title} ` })).toEqual({
      ...rename,
      title,
    });
    expect(sideChatUpdateTitleSchema.parse(regenerate)).toEqual(regenerate);
    for (const invalid of [
      rename,
      { ...rename, title: "  " },
      { ...rename, title: title + "a" },
      { ...regenerate, title },
      { ...regenerate, id: "" },
      { ...regenerate, action: "other" },
    ]) {
      expect(sideChatUpdateTitleSchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("routes a child removal on the workspace stream", () => {
    const removed = agentSessionLiveEnvelopeSchema.parse({
      ...workspace,
      runnerId,
      type: "side_chat_record_changed",
      id: "child",
      record: null,
      sequence: 9,
    });
    expect(agentSessionLiveEnvelopeScope(removed)).toEqual({ ...workspace, runnerId });
  });
});
