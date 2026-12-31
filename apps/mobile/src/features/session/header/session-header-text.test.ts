import { BUILTIN_WORKFLOW_DESIGNER_ROLE_ID } from "@openducktor/contracts";
import { createTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { describe, expect, test } from "bun:test";
import { sessionHeaderText } from "./session-header-text";

const base = {
  task: null,
  sessionTitle: null,
  taskTitle: null,
  runtimeKind: "claude",
  selectedModel: null,
  modelCatalog: null,
} as const;

describe("sessionHeaderText", () => {
  test("a task session shows the task title, its role, and the runtime", () => {
    const text = sessionHeaderText({
      ...base,
      owner: { kind: "task", taskId: "odt-1", role: "build" },
      readOnly: false,
      sessionTitle: "Build session",
      taskTitle: "Add the login form",
      task: createTaskCardFixture({ id: "odt-1" }),
    });
    expect(text.title).toBe("Add the login form");
    expect(text.details).toHaveLength(2);
    expect(text.accessibilityLabel).toStartWith("Add the login form, Task session, ");
  });

  test("a task session shows the session title while the task loads", () => {
    expect(
      sessionHeaderText({
        ...base,
        owner: { kind: "task", taskId: "odt-1", role: "build" },
        readOnly: false,
        sessionTitle: "Build session",
      }).title,
    ).toBe("Build session");
  });

  test("a read-only session without a title is subagent activity", () => {
    const text = sessionHeaderText({ ...base, owner: { kind: "none" }, readOnly: true });
    expect(text.title).toBe("Subagent activity");
    expect(text.details[0]).toBe("Read only");
    expect(text.accessibilityLabel).toBe("Subagent activity, Subagent session, read only, Claude");
  });

  test("a chat shows the title of its start until the host names it", () => {
    const titleOf = (generatedTitle: string | null) =>
      sessionHeaderText({
        ...base,
        owner: { kind: "chat", record: workspaceSessionRecord("chat-1", { generatedTitle }) },
        readOnly: false,
        startupTitle: "Fix the login",
      }).title;
    expect(titleOf(null)).toBe("Fix the login");
    expect(titleOf("Fix the login form")).toBe("Fix the login form");
  });

  test("a chat without a role announces the session kind only once", () => {
    const text = sessionHeaderText({
      ...base,
      owner: { kind: "chat", record: workspaceSessionRecord("chat-1") },
      readOnly: false,
    });
    expect(text.details).toEqual(["Session", "Claude"]);
    expect(text.accessibilityLabel).toBe("Chat chat-1, Session, Claude");
  });

  test.each([
    [BUILTIN_WORKFLOW_DESIGNER_ROLE_ID, "Workflow designer", "Built-in role: Workflow designer"],
    ["role-1", "Workflow designer", "Custom role: Workflow designer"],
  ])("a chat with role %s names the kind of its role to a screen reader", (id, name, spoken) => {
    const text = sessionHeaderText({
      ...base,
      owner: {
        kind: "chat",
        record: workspaceSessionRecord("chat-1", {
          roleSnapshot: { id, name, systemPrompt: "Instructions" },
        }),
      },
      readOnly: false,
    });
    expect(text.details[0]).toBe(name);
    expect(text.accessibilityLabel).toBe(`Chat chat-1, Session, ${spoken}, Claude`);
  });

  test("a session without an owner has no role", () => {
    const text = sessionHeaderText({ ...base, owner: { kind: "none" }, readOnly: false });
    expect(text.title).toBe("Session");
    expect(text.details).toHaveLength(1);
    expect(text.accessibilityLabel).toBe("Session, Claude");
  });
});
