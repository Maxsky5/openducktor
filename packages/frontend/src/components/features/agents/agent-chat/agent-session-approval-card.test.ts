import { describe, expect, mock, test } from "bun:test";
import { fireEvent, render } from "@testing-library/react";
import { act, type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentSessionApprovalCard } from "./agent-session-approval-card";

const approvalRequest = {
  requestId: "approval-1",
  requestType: "runtime_tool" as const,
  title: "Approve runtime tool",
  affectedPaths: ["src/app.ts", "docs/spec.md"],
  supportedReplyOutcomes: ["approve_once" as const, "approve_turn" as const, "reject" as const],
};

type CardProps = ComponentProps<typeof AgentSessionApprovalCard>;

const renderCard = (
  request: CardProps["request"],
  runtimeSupportedReplyOutcomes: CardProps["runtimeSupportedReplyOutcomes"] = [
    "approve_once",
    "approve_session",
    "reject",
  ],
): string =>
  renderToStaticMarkup(
    createElement(AgentSessionApprovalCard, {
      rejectScope: null,
      request,
      runtimeSupportedReplyOutcomes,
      onReply: async () => {},
    }),
  );

describe("AgentSessionApprovalCard", () => {
  test("shows each value of a Routine change in place of the tool input", () => {
    const request = { ...approvalRequest, tool: { name: "odt_create_routine", input: {} } };
    const created = renderCard({
      ...request,
      title: "Create Routine “Morning review”",
      routineReview: {
        action: "create",
        name: "Morning review",
        details: {
          prompt: "Review the changes of yesterday.",
          scheduleText: "Every day at 08:00",
          nextRunAt: "2027-01-05T07:00:00.000Z",
          timeZone: "Europe/Paris",
          model: "Claude · haiku",
          runner: "Desk Mac",
          workLocation: "New worktree",
          targetBranch: "origin/main",
          role: null,
          sessionsToKeep: "5",
        },
      },
    });
    for (const text of [
      "Create Routine “Morning review”",
      "Review the changes of yesterday.",
      "Every day at 08:00",
      "Tue, Jan 5 at 08:00 · Europe/Paris",
      "Desk Mac",
      "origin/main",
      "No role",
    ])
      expect(created).toContain(text);
    expect(created).not.toContain("odt_create_routine");

    const updated = renderCard({
      ...request,
      routineReview: {
        action: "update",
        name: "Morning review",
        changes: [{ setting: "Model", before: "Claude · haiku", after: "Codex · luna" }],
      },
    });
    expect(updated).toContain("Claude · haiku");
    expect(updated).toContain("Codex · luna");
  });

  test("shows lasting project scope and saved rules before sending always", async () => {
    const onReply = mock(async () => {});
    const view = render(
      createElement(AgentSessionApprovalCard, {
        request: {
          ...approvalRequest,
          supportedReplyOutcomes: ["approve_once", "approve_always", "reject"],
          persistentGrant: {
            scope: "project",
            projectDirectory: "/repo",
            rules: [{ action: "shell", resource: "git status*" }],
          },
        },
        rejectScope: "Reject also cancels the other pending approval of this step.",
        runtimeSupportedReplyOutcomes: ["approve_once", "approve_always", "reject"],
        onReply,
      }),
    );
    try {
      expect(view.getByText(/future sessions in/).textContent).toContain("/repo");
      expect(view.getByText("shell: git status*")).toBeTruthy();
      expect(
        view.getByText("Reject also cancels the other pending approval of this step."),
      ).toBeTruthy();
      expect(onReply).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(view.getByRole("button", { name: "Allow for project" }));
      });
      expect(onReply).toHaveBeenCalledWith("approval-1", "approve_always");
    } finally {
      view.unmount();
    }
  });

  test("collapse keeps feedback visible and preserves reply availability", async () => {
    const onReply = mock(async () => {});
    const props = {
      request: approvalRequest,
      rejectScope: null,
      runtimeSupportedReplyOutcomes: null,
      errorMessage: "Retry approval",
      disabled: true,
      isSubmitting: true,
      onReply,
    };
    const view = render(createElement(AgentSessionApprovalCard, props));
    try {
      await act(async () => {
        fireEvent.click(view.getByText("Approval required"));
      });
      expect(
        view.getByRole("button", { name: "Expand permission request" }).hasAttribute("disabled"),
      ).toBe(false);
      expect(view.getByText("Retry approval")).toBeTruthy();
      expect(view.getByText(/Runtime approval capabilities are unavailable/)).toBeTruthy();
      expect(view.getByText("Submitting approval choice…")).toBeTruthy();
      expect(view.getByText("Affected paths:").closest("[hidden]")).not.toBeNull();
      expect(onReply).not.toHaveBeenCalled();
      await act(async () => {
        view.rerender(
          createElement(AgentSessionApprovalCard, {
            ...props,
            runtimeSupportedReplyOutcomes: ["approve_once", "reject"],
          }),
        );
      });
      expect(view.queryByRole("button", { name: "Approve once" })).toBeNull();
      await act(async () => {
        fireEvent.click(view.getByText("Action required"));
      });
      expect(view.getByRole("button", { name: "Approve once" }).hasAttribute("disabled")).toBe(
        true,
      );
      expect(onReply).not.toHaveBeenCalled();
      await act(async () => {
        view.rerender(
          createElement(AgentSessionApprovalCard, {
            ...props,
            runtimeSupportedReplyOutcomes: ["approve_once", "reject"],
            disabled: false,
            isSubmitting: false,
          }),
        );
      });
      await act(async () => {
        fireEvent.click(view.getByRole("button", { name: "Approve once" }));
      });
      expect(onReply).toHaveBeenCalledTimes(1);
      expect(onReply).toHaveBeenCalledWith("approval-1", "approve_once");
    } finally {
      view.unmount();
    }
  });

  test("renders only outcomes supported by the active runtime", () => {
    const html = renderCard(approvalRequest);

    expect(html).toContain("Approve once");
    expect(html).toContain("Reject");
    expect(html).not.toContain("Approve for turn");
  });

  test("renders the affected paths", () => {
    const html = renderCard(approvalRequest);

    expect(html).toContain("Affected paths:");
    expect(html).toContain("src/app.ts");
    expect(html).toContain("docs/spec.md");
  });

  test("renders non-command tool input for approval context", () => {
    const html = renderCard({
      ...approvalRequest,
      requestType: "file_change" as const,
      title: "Approve edit",
      tool: {
        name: "Edit",
        input: {
          file_path: "apps/api/src/lib/auth.ts",
          old_string: "socialProviders: {",
          new_string: "socialProviders: { facebook: {} }",
        },
      },
    });

    expect(html).toContain("Tool input:");
    expect(html).toContain("apps/api/src/lib/auth.ts");
    expect(html).toContain("socialProviders");
  });

  test("does not duplicate command tool input when command details are already rendered", () => {
    const html = renderCard({
      ...approvalRequest,
      requestType: "command_execution" as const,
      title: "Approve command",
      command: {
        command: "grep -rn facebook apps/api/src/lib/auth.ts",
        workingDirectory: "/workspace",
      },
      tool: {
        name: "Bash",
        input: {
          command: "grep -rn facebook apps/api/src/lib/auth.ts",
        },
      },
    });

    expect(html).toContain("Command: grep -rn facebook apps/api/src/lib/auth.ts");
    expect(html).not.toContain("Tool input:");
  });

  test("labels subagent approval requests", () => {
    const html = renderCard({
      ...approvalRequest,
      source: {
        kind: "subagent",
        parentExternalSessionId: "parent-session",
        childExternalSessionId: "child-session",
      },
    });

    expect(html).toContain("Subagent request");
  });

  test("keeps reply controls disabled when runtime capabilities are unavailable", () => {
    const html = renderCard(approvalRequest, null);

    expect(html).not.toContain("Approve once");
    expect(html).not.toContain("Reject");
    expect(html).toContain("Runtime approval capabilities are unavailable for this request.");
    expect(html).toContain("Refresh runtime checks or open the session again, then try again.");
  });
});
