import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { managedRunMessage } from "@openducktor/frontend-core/sessions/transcript/managed-subagents";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import { QueryProvider } from "@/test-utils/query-provider";
import { describe, expect, jest, mock, setSystemTime, spyOn, test } from "bun:test";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { formatModelMention } from "@openducktor/contracts";
import { SubagentMessage } from "./subagent-message";
import {
  nativeRow,
  OpenSubagentContext,
  type NativeRow,
} from "@/features/session-panels/session-child-rows";
import { SessionSubagentDetails } from "@/features/session-panels/session-subagent-details";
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
  const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace" };
  const run = {
    subagentId: "review",
    runId: "first",
    title: "Inspect changes",
    model: {
      runtimeKind: "claude" as const,
      runtimeProfileId: "claude",
      providerId: "team",
      modelId: "opus",
    },
    startedAt: "2026-12-01T10:00:00Z",
    waitingFor: [],
    pendingInput: [],
    status: "active" as const,
  };
  const showDetails = async (action: HTMLElement) => {
    // Fake only the hover delay. The popover uses real timers when React mounts it.
    await act(async () => {
      jest.useFakeTimers();
      try {
        fireEvent.pointerOver(action, { pointerType: "mouse" });
        jest.advanceTimersByTime(500);
      } finally {
        jest.useRealTimers();
      }
    });
    return within(screen.getByRole("dialog", { name: "Subagent details" }));
  };
  test("opens the child and shows its origin and selected model once in the popover", async () => {
    const meta = managedRunMessage({
      ...run,
      status: "succeeded",
      preview: "Done",
      promptPreview: "Check with " + formatModelMention(run.model),
      executedModel: "reported-opus",
    }).meta;
    const open = mock();
    render(
      <QueryProvider>
        <Card
          parentSession={parentSession}
          meta={{
            ...meta,
            externalSessionId: "child",
            sourceSession: { ...parentSession, runtimeKind: "claude", sessionScope: null },
          }}
          onOpenTranscript={open}
        />
      </QueryProvider>,
    );
    const action = screen.getByRole("button", { name: "View subagent session" });
    expect(within(action).getByRole("img", { name: /Claude/ })).toBeTruthy();
    expect(screen.queryByText("OpenDucktor subagent")).toBeNull();
    const preview = await showDetails(action);
    expect(preview.getByText("OpenDucktor subagent")).toBeTruthy();
    expect(preview.getByRole("img", { name: "Claude" }).getAttribute("aria-description")).toContain(
      "team",
    );
    expect(preview.getByTitle("opus · Claude · Default · team").textContent).toBe("opus");
    expect(preview.getByText(/Check with/).textContent).toBe("Check with opus");
    expect(
      preview.queryByText(/^(Harness|Profile|Default|Claude|Requested|Reported|reported-opus)$/),
    ).toBeNull();
    fireEvent.click(action);
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({ runtimeKind: "claude", subagentId: "review" }),
      }),
    );
  });
  test("a failed launch explains recovery in details without announcing another error", async () => {
    const problem = { reason: "Profile unavailable.", correction: "Choose an enabled profile." };
    const meta = managedRunMessage(
      { ...run, status: "failed", delivery: "delivered", problem },
      scope,
    ).meta;
    render(
      <ClientConnectionProvider connection={createTestClientConnection()}>
        <Card parentSession={parentSession} meta={meta} onOpenTranscript={mock()} />
      </ClientConnectionProvider>,
    );
    const reason = screen.getByText(problem.reason);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "View subagent session" })).toBeNull();
    const preview = await showDetails(reason);
    expect(preview.getByText("Next step")).toBeTruthy();
    expect(preview.getByText("Parent notified")).toBeTruthy();
    expect(preview.getByText(problem.correction)).toBeTruthy();
  });
  test("the compact stop control acts on the child without opening its session", async () => {
    const pending = Promise.withResolvers<undefined>();
    const stop = mock(() => pending.promise);
    const open = mock();
    const meta = managedRunMessage(run, scope).meta;
    render(
      <QueryProvider connection={createTestClientConnection({ client: { subagentStop: stop } })}>
        <Card
          parentSession={parentSession}
          meta={{ ...meta, externalSessionId: "child" }}
          onOpenTranscript={open}
        />
      </QueryProvider>,
    );
    const button = screen.getByRole("button", { name: "Stop subagent · Inspect changes" });
    expect(screen.getByRole("button", { name: "View subagent session" }).contains(button)).toBe(
      false,
    );
    fireEvent.click(button);
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
    expect(stop).toHaveBeenCalledWith({ ...scope, subagentId: run.subagentId });
    pending.resolve(undefined);
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    expect(open).not.toHaveBeenCalled();
  });

  test("warns before a manual resend and addresses only this run", async () => {
    const send = mock(async () => {
      throw new Error("The parent is stopped.");
    });
    const connection = createTestClientConnection({ client: { subagentResultResend: send } });
    const meta = managedRunMessage(
      {
        ...run,
        status: "succeeded",
        preview: "Done",
        delivery: "unknown",
        deliveryProblem: {
          reason: "Missing receipt",
          correction: "Check for a recent parent receipt.",
        },
      },
      scope,
    ).meta;
    render(
      <ClientConnectionProvider connection={connection}>
        <Card parentSession={parentSession} meta={meta} onOpenTranscript={mock()} />
      </ClientConnectionProvider>,
    );
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: /Resend result/ })).toBeNull();
    const review = screen.getByRole("button", { name: /Delivery unknown/ });
    fireEvent.click(review);
    expect(review.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Check for a recent parent receipt/)).toBeTruthy();
    expect(screen.getByText(/can duplicate the result/)).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Resend result/ }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("The parent is stopped."),
    );
    expect(send).toHaveBeenCalledWith({ ...scope, runId: "first", subagentId: "review" });
  });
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

  test("a waiting subagent keeps the same elapsed time in the transcript and session details", () => {
    jest.useFakeTimers();
    const startedAtMs = Date.UTC(2026, 1, 22, 10, 36);
    setSystemTime(startedAtMs + 12_000);
    const meta = createSubagentMeta({ status: "running", startedAtMs });
    try {
      const row = {
        ...nativeRow(meta, parentSession),
        state: "waiting_for_input" as const,
        pendingCount: 1,
      };
      const view = render(
        <>
          <Card parentSession={parentSession} meta={meta} onOpenTranscript={mock()} />
          <SessionSubagentDetails rows={[row]} onOpen={undefined} onOpenTab={undefined} />
        </>,
      );
      act(() => {
        jest.advanceTimersByTime(3_000);
      });
      expect(view.getAllByText("15s")).toHaveLength(2);
      expect(jest.getTimerCount()).toBe(1);
      view.unmount();
      expect(jest.getTimerCount()).toBe(0);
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
    "offers details instead of a session link when the $missing is unavailable",
    ({ parent, externalSessionId }) => {
      render(
        <Card
          parentSession={parent}
          meta={createSubagentMeta({ externalSessionId })}
          onOpenTranscript={mock()}
        />,
      );
      expect(screen.queryByRole("button", { name: "View subagent session" })).toBeNull();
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

  test("opens and dismisses details for a card without a transcript", () => {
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
    expect(screen.queryByRole("button", { name: "View subagent session" })).toBeNull();
    expect(screen.getByRole("img", { name: /OpenCode runtime/ })).toBeTruthy();
    expect(screen.getByText("Queued")).toBeTruthy();
    expect(screen.getByText("build, background").classList.contains("sr-only")).toBe(true);
    const trigger = screen.getByRole("button", { name: "Show subagent details" });
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Subagent details" })).toBeTruthy();
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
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
      for (const value of [
        "build",
        "background",
        "Native subagent",
        "Completed",
        "The tests passed.",
      ])
        expect(within(preview).getByText(value)).toBeTruthy();
      expect(within(preview).getByRole("img", { name: "OpenCode" })).toBeTruthy();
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
