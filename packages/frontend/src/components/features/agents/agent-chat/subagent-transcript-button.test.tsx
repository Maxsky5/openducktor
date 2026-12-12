import { describe, expect, mock, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { SubagentTranscriptButton } from "./subagent-transcript-button";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const runtimeKind = "opencode" as const;
const parentSession: AgentSessionTranscriptTarget = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "parent",
  runtimeKind,
  workingDirectory: "/repo-a",
};

const createSubagentMeta = (overrides: Partial<SubagentMeta> = {}): SubagentMeta => ({
  kind: "subagent",
  partId: "part-1",
  correlationKey: "session:assistant-1:session-child-1",
  status: "completed",
  agent: "build",
  description: "Did work",
  externalSessionId: "session-child-1",
  ...overrides,
});

describe("SubagentTranscriptButton", () => {
  test("opens a read-only session view request for subagent cards", () => {
    const onOpenTranscript = mock(() => {});

    render(
      <SubagentTranscriptButton
        parentSession={parentSession}
        meta={createSubagentMeta()}
        onOpenTranscript={onOpenTranscript}
      />,
    );

    expect(screen.getByRole("button", { name: "View subagent session" }).textContent).toContain(
      "Subagent session",
    );

    fireEvent.click(screen.getByRole("button", { name: "View subagent session" }));

    expect(onOpenTranscript).toHaveBeenCalledWith(
      expect.objectContaining({
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "session-child-1",
          runtimeKind,
          workingDirectory: "/repo-a",
        },
        title: "Did work",
      }),
    );
  });

  test("opens a historical subagent on the runtime and scope of its native segment", () => {
    const onOpenTranscript = mock(() => {});
    const sessionScope = {
      kind: "workflow",
      workspaceId: "workspace",
      taskId: "task",
      role: "build",
    } as const;

    render(
      <SubagentTranscriptButton
        parentSession={{
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "parent",
          runtimeKind: "codex",
          workingDirectory: "/repo-b",
        }}
        meta={createSubagentMeta({
          sourceSession: { ...parentSession, externalSessionId: "previous", sessionScope },
        })}
        onOpenTranscript={onOpenTranscript}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View subagent session" }));

    expect(onOpenTranscript).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: expect.objectContaining({ externalSessionId: "previous" }),
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "session-child-1",
          runtimeKind,
          workingDirectory: "/repo-a",
          sessionScope,
        },
        title: "Did work",
      }),
    );
  });

  test("opens running subagent transcript requests with runtime identity", () => {
    const onOpenTranscript = mock(() => {});

    render(
      <SubagentTranscriptButton
        parentSession={parentSession}
        meta={createSubagentMeta({ status: "running" })}
        onOpenTranscript={onOpenTranscript}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "View subagent session" }));

    expect(onOpenTranscript).toHaveBeenCalledWith(
      expect.objectContaining({
        target: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "session-child-1",
          runtimeKind,
          workingDirectory: "/repo-a",
        },
        title: "Did work",
      }),
    );
  });

  test("does not render when subagent session id is unavailable", () => {
    const { rerender } = render(
      <SubagentTranscriptButton
        parentSession={parentSession}
        meta={createSubagentMeta()}
        onOpenTranscript={() => {}}
      />,
    );

    const metaWithoutSessionId = createSubagentMeta();
    delete metaWithoutSessionId.externalSessionId;

    rerender(
      <SubagentTranscriptButton
        parentSession={parentSession}
        meta={metaWithoutSessionId}
        onOpenTranscript={() => {}}
      />,
    );

    expect(screen.queryByRole("button", { name: "View subagent session" })).toBeNull();
  });

  test("does not downgrade subagent cards to workflow transcripts when runtime context is unavailable", () => {
    render(
      <SubagentTranscriptButton
        parentSession={null}
        meta={createSubagentMeta()}
        onOpenTranscript={() => {}}
      />,
    );

    expect(screen.queryByRole("button", { name: "View subagent session" })).toBeNull();
  });

  test("does not render when working directory is unavailable", () => {
    const { rerender } = render(
      <SubagentTranscriptButton
        parentSession={null}
        meta={createSubagentMeta()}
        onOpenTranscript={() => {}}
      />,
    );

    expect(screen.queryByRole("button", { name: "View subagent session" })).toBeNull();

    rerender(
      <SubagentTranscriptButton
        parentSession={{ ...parentSession, workingDirectory: "   " }}
        meta={createSubagentMeta()}
        onOpenTranscript={() => {}}
      />,
    );

    expect(screen.queryByRole("button", { name: "View subagent session" })).toBeNull();
  });

  test("prevents parent summary clicks when opening the session view", () => {
    const onOpenTranscript = mock(() => {});
    const onParentClick = mock(() => {});
    document.body.addEventListener("click", onParentClick);

    try {
      render(
        <SubagentTranscriptButton
          parentSession={parentSession}
          meta={createSubagentMeta()}
          onOpenTranscript={onOpenTranscript}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "View subagent session" }));

      expect(onOpenTranscript).toHaveBeenCalledTimes(1);
      expect(onParentClick).not.toHaveBeenCalled();
    } finally {
      document.body.removeEventListener("click", onParentClick);
    }
  });

  test("renders the transcript action as a labeled outline button", () => {
    render(
      <SubagentTranscriptButton
        parentSession={parentSession}
        meta={createSubagentMeta()}
        onOpenTranscript={() => {}}
      />,
    );

    const button = screen.getByRole("button", { name: "View subagent session" });
    expect(button.className).toContain("shrink-0");
    expect(button.getAttribute("title")).toBe("View subagent session");
    expect(button.textContent).toContain("Subagent session");
  });
});
