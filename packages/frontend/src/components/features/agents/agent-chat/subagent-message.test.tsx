import { documentVisibility } from "@/features/session-navigation/document-visibility";
import { describe, expect, jest, mock, setSystemTime, spyOn, test } from "bun:test";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
    expect(screen.getByText("Completed").closest(".sr-only")).toBeNull();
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
      expect(jest.getTimerCount()).toBe(0);
      expect(screen.getByText("6.5s")).toBeTruthy();
      expect(screen.getByText("10:36 PM")).toBeTruthy();
    } finally {
      jest.useRealTimers();
      setSystemTime();
    }
  });

  test("shares one clock across running cards and catches up after the app was hidden", () => {
    jest.useFakeTimers();
    const start = Date.UTC(2026, 1, 22, 10, 36);
    setSystemTime(start + 5_500);
    const visibility = spyOn(documentVisibility, "isHidden").mockReturnValue(false);
    const props = { parentSession, onOpenTranscript: mock() };
    const first = createSubagentMeta({ status: "running", startedAtMs: start });
    const second = createSubagentMeta({ status: "running", startedAtMs: start - 2_250 });
    try {
      const cards = render(
        <>
          <Card {...props} meta={first} />
          <Card {...props} meta={second} />
        </>,
      );
      expect(jest.getTimerCount()).toBe(1);
      act(() => {
        jest.advanceTimersByTime(600);
      });
      expect(screen.getByText("6s")).toBeTruthy();
      expect(screen.getByText("8s")).toBeTruthy();
      visibility.mockReturnValue(true);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      act(() => {
        jest.advanceTimersByTime(60_000);
      });
      expect(jest.getTimerCount()).toBe(0);
      expect(screen.getByText("6s")).toBeTruthy();
      visibility.mockReturnValue(false);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(screen.getByText("1m6s")).toBeTruthy();
      expect(screen.getByText("1m8s")).toBeTruthy();
      expect(jest.getTimerCount()).toBe(1);
      cards.unmount();
      jest.advanceTimersByTime(1_000);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      visibility.mockRestore();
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

    expect(screen.getByText("Running").closest(".sr-only")).toBeNull();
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
    expect(screen.getByText("build, background").classList.contains("sr-only")).toBe(true);
  });

  test("shows the error on the second line and keeps its full text selectable in the preview", async () => {
    render(
      <Card
        parentSession={parentSession}
        meta={createSubagentMeta({ status: "error", error: "Permission denied" })}
        onOpenTranscript={mock()}
      />,
    );
    const action = screen.getByRole("button", { description: /Failed.*Permission denied/ });
    expect(
      within(action).getByText("Permission denied").classList.contains("text-destructive"),
    ).toBe(true);
    fireEvent.pointerOver(action, { pointerType: "mouse" });
    const details = await screen.findByRole("dialog", { name: "Subagent details" });
    expect(within(details).getByText("Permission denied").closest("button")).toBeNull();
  });

  test("previews the reply and shows the agent details only after a half-second hover", () => {
    jest.useFakeTimers();
    try {
      const open = mock();
      render(
        <Card
          parentSession={parentSession}
          meta={createSubagentMeta({
            executionMode: "background",
            responsePreview: "The tests passed.",
          })}
          onOpenTranscript={open}
        />,
      );
      const action = screen.getByRole("button", { description: /Completed.*The tests passed/ });
      expect(within(action).getByText("The tests passed.")).toBeTruthy();
      fireEvent.pointerOver(action, { pointerType: "mouse" });
      act(() => {
        jest.advanceTimersByTime(499);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      act(() => {
        jest.advanceTimersByTime(1);
      });
      const preview = screen.getByRole("dialog", { name: "Subagent details" });
      for (const value of ["build", "background", "OpenCode", "Completed", "The tests passed."])
        expect(within(preview).getByText(value)).toBeTruthy();
      fireEvent.pointerOut(action, { relatedTarget: preview });
      fireEvent.blur(action, { relatedTarget: preview });
      act(() => {
        jest.advanceTimersByTime(150);
      });
      expect(screen.getByRole("dialog")).toBe(preview);
      fireEvent.click(action);
      expect(open).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("cancels the preview on a short hover or touch", () => {
    jest.useFakeTimers();
    try {
      render(
        <Card
          parentSession={parentSession}
          meta={createSubagentMeta()}
          onOpenTranscript={mock()}
        />,
      );
      const action = screen.getByRole("button");
      fireEvent.pointerOver(action, { pointerType: "mouse" });
      fireEvent.pointerOut(action, { relatedTarget: document.body });
      fireEvent.pointerOver(action, { pointerType: "touch" });
      act(() => {
        jest.advanceTimersByTime(600);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
