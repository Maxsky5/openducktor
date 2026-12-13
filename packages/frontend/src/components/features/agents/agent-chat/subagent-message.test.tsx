import { describe, expect, jest, mock, setSystemTime, test } from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { SubagentMessage } from "./subagent-message";
import { OpenSubagentContext, type NativeRow } from "@/features/session-panels/session-child-rows";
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

function Card({
  parentSession,
  meta,
  onOpenTranscript,
}: {
  parentSession: AgentSessionTranscriptTarget | null;
  meta: SubagentMeta;
  onOpenTranscript: (row: NativeRow) => void;
}) {
  return (
    <OpenSubagentContext value={onOpenTranscript}>
      <SubagentMessage
        parentSession={parentSession}
        meta={meta}
        timeLabel="10:36 PM"
        pendingCount={0}
      />
    </OpenSubagentContext>
  );
}

describe("SubagentMessage", () => {
  test("opens a read-only session view request for subagent cards", () => {
    const onOpenTranscript = mock(() => {});

    render(
      <Card
        parentSession={parentSession}
        meta={createSubagentMeta()}
        onOpenTranscript={onOpenTranscript}
      />,
    );

    const action = screen.getByRole("button", { name: "View subagent session" });
    expect(action.contains(screen.getByText("Did work"))).toBe(true);
    expect(screen.getByText("Completed").classList.contains("sr-only")).toBe(true);
    expect(screen.getByRole("button", { description: /Did work.*build.*Completed/ })).toBe(action);
    fireEvent.click(screen.getByText("Did work"));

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

  test("leads with the task and shows both duration and start time", () => {
    render(
      <Card
        parentSession={parentSession}
        meta={createSubagentMeta({
          agent: "general",
          description: "Write a short poem",
          executionMode: "background",
          startedAtMs: 1000,
          endedAtMs: 7500,
        })}
        onOpenTranscript={mock()}
      />,
    );
    expect(
      screen.getByRole("button", {
        description: /Write a short poem.*general.*background.*Completed.*6\.5s.*10:36 PM/,
      }),
    ).toBeTruthy();
    expect(screen.getByText("6.5s")).toBeTruthy();
    expect(screen.getByText("10:36 PM").closest(".sr-only")).toBeNull();
  });

  test("counts from the recorded start and stops at the recorded duration", () => {
    const startedAtMs = Date.UTC(2026, 1, 22, 10, 36);
    const props = { parentSession, onOpenTranscript: mock() };
    jest.useFakeTimers();
    setSystemTime(startedAtMs + 5_750);
    try {
      const running = createSubagentMeta({ status: "running", startedAtMs });
      const card = render(<Card {...props} meta={running} />);
      expect(screen.getByText("5s")).toBeTruthy();
      act(() => {
        jest.advanceTimersByTime(250);
      });
      expect(screen.getByText("6s")).toBeTruthy();
      act(() => {
        jest.advanceTimersByTime(1_000);
      });
      expect(screen.getByText("7s")).toBeTruthy();
      const completed = createSubagentMeta({ startedAtMs, endedAtMs: startedAtMs + 6_500 });
      card.rerender(<Card {...props} meta={completed} />);
      act(() => {
        jest.advanceTimersByTime(2_000);
      });
      expect(screen.getByText("6.5s")).toBeTruthy();
      expect(screen.getByText("10:36 PM")).toBeTruthy();
    } finally {
      jest.useRealTimers();
      setSystemTime();
    }
  });

  test.each(["", "build"])("uses the agent name once for description %j", (description) => {
    render(
      <Card
        parentSession={parentSession}
        meta={createSubagentMeta({ description })}
        onOpenTranscript={mock()}
      />,
    );
    expect(screen.getAllByText("build")).toHaveLength(1);
    expect(screen.getByText("Completed")).toBeTruthy();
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
      <Card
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
      <Card
        parentSession={parentSession}
        meta={createSubagentMeta({ status: "running" })}
        onOpenTranscript={onOpenTranscript}
      />,
    );

    expect(screen.getByText("Running").classList.contains("sr-only")).toBe(true);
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

  test.each([
    { missing: "session ID", parent: parentSession, externalSessionId: "" },
    { missing: "runtime", parent: null, externalSessionId: "child" },
    {
      missing: "directory",
      parent: { ...parentSession, workingDirectory: "   " },
      externalSessionId: "child",
    },
  ])(
    "keeps the card readable without an action when the $missing is unavailable",
    ({ parent, externalSessionId }) => {
      render(
        <Card
          parentSession={parent}
          meta={createSubagentMeta({ externalSessionId })}
          onOpenTranscript={mock()}
        />,
      );
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.getByText("Did work")).toBeTruthy();
      expect(screen.getByText("Completed")).toBeTruthy();
    },
  );

  test("prevents parent summary clicks when opening the session view", () => {
    const onOpenTranscript = mock(() => {});
    const onParentClick = mock(() => {});
    document.body.addEventListener("click", onParentClick);

    try {
      render(
        <Card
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

  test("shows the runtime and status without an action when there is no transcript", () => {
    render(
      <Card
        parentSession={parentSession}
        meta={createSubagentMeta({
          externalSessionId: "",
          status: "pending",
          executionMode: "background",
        })}
        onOpenTranscript={mock()}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("img", { name: /OpenCode runtime/ })).toBeTruthy();
    expect(screen.getByText("Queued")).toBeTruthy();
    expect(screen.getByText("build · background")).toBeTruthy();
  });

  test("keeps error details outside the action so they can be selected", () => {
    render(
      <Card
        parentSession={parentSession}
        meta={createSubagentMeta({ status: "error", error: "Permission denied" })}
        onOpenTranscript={mock()}
      />,
    );
    expect(screen.getByText("Permission denied").closest("button")).toBeNull();
    expect(screen.getByText("Failed").classList.contains("sr-only")).toBe(true);
    expect(screen.getByText("Failed").closest("button")).toBeTruthy();
  });
});
