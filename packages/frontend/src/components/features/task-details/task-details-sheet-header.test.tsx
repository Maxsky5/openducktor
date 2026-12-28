import { QueryProvider } from "@/test-utils/query-provider";
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import { createGitProviderContextFixture } from "@/test-utils/shared-test-fixtures";
import { SettingsModalContext } from "@/components/features/settings/settings-modal-context";
import { Sheet } from "@/components/ui/sheet";
import { TaskDetailsSheetHeader as ProductionTaskDetailsSheetHeader } from "./task-details-sheet-header";

type HeaderProps = Parameters<typeof ProductionTaskDetailsSheetHeader>[0];
const settingsModal = { openSettings: () => {} };

/** The header in the sheet that gives its title the dialog context. */
const TaskDetailsSheetHeader = (props: Omit<HeaderProps, "workspaceId">) => (
  <QueryProvider>
    <SettingsModalContext value={settingsModal}>
      <Sheet>
        <ProductionTaskDetailsSheetHeader workspaceId="workspace-1" {...props} />
      </Sheet>
    </SettingsModalContext>
  </QueryProvider>
);

describe("TaskDetailsSheetHeader", () => {
  test("shows the task title as the one heading of the sheet", () => {
    const task = createTaskCardFixture({ title: "Ship the board" });
    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, { task, taskLabels: [] }),
    );
    expect(html.match(/<h2/g)).toHaveLength(1);
    expect(html).toContain('title="Ship the board">Ship the board</span></h2>');
  });

  test("shows when the task was created and last updated", () => {
    const task = createTaskCardFixture({
      createdAt: "2026-03-10T08:00:00.000Z",
      updatedAt: "2026-03-12T12:24:09.000Z",
    });
    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, { task, taskLabels: [] }),
    );
    expect(html).toContain('Created <time dateTime="2026-03-10T08:00:00.000Z"');
    expect(html).toContain('Updated <time dateTime="2026-03-12T12:24:09.000Z"');
  });

  test("hides Detect PR without provider support", () => {
    const task = createTaskCardFixture({ id: "TASK-3", status: "human_review" });
    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
        gitProviderContext: null,
        onDetectPullRequest: () => {},
      }),
    );
    expect(html).not.toContain("task-details-detect-pr-button");
  });

  test("disables Detect PR and shows the provider health error", () => {
    const task = createTaskCardFixture({ id: "TASK-3", status: "human_review" });
    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
        gitProviderContext: createGitProviderContextFixture({ available: false }),
        onDetectPullRequest: () => {},
      }),
    );
    expect(html).toContain("task-details-detect-pr-button");
    expect(html).toContain("disabled");
    expect(html).toContain("Sign in to GitHub CLI.");
    expect(html).toContain('aria-describedby="task-details-detect-pr-error"');
    expect(html).toContain('aria-label="Dismiss"');
    expect(html).toContain('aria-label="Open Git settings"');
    // The disabled button keeps pointer events, so its title shows the reason after a dismissal.
    expect(html).toMatch(/disabled:pointer-events-auto[^>]*title="Sign in to GitHub CLI\."/);
  });

  test("disables Detect PR and shows the provider read error", () => {
    const task = createTaskCardFixture({ id: "TASK-3", status: "human_review" });
    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
        gitProviderReadError: "Could not load the current Git provider: connection failed",
        onDetectPullRequest: () => {},
      }),
    );

    expect(html).toContain("task-details-detect-pr-button");
    expect(html).toContain("disabled");
    expect(html).toContain("Could not load the current Git provider: connection failed");
  });

  test("hides unsupported Detect PR when the provider refresh fails", () => {
    const task = createTaskCardFixture({ id: "TASK-3", status: "human_review" });
    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
        gitProviderContext: createGitProviderContextFixture({ supportsPullRequests: false }),
        gitProviderReadError: "Could not load the current Git provider: connection failed",
        onDetectPullRequest: () => {},
      }),
    );

    expect(html).not.toContain("task-details-detect-pr-button");
  });

  test("renders qa rejected badge for qa-rework tasks", () => {
    const task = createTaskCardFixture({
      id: "TASK-1",
      title: "Fix OAuth flow",
      status: "in_progress",
      artifactSummary: {
        spec: { present: false, updatedAt: undefined },
        plan: { present: false, updatedAt: undefined },
        qaReport: { present: true, updatedAt: "2026-02-22T10:00:00.000Z", verdict: "rejected" },
      },
    });

    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
      }),
    );

    expect(html).toContain("QA Rejected");
  });

  test("renders pull request tag alongside the other header badges", () => {
    const task = createTaskCardFixture({
      id: "TASK-2",
      pullRequest: {
        providerId: "github",
        number: 110,
        url: "https://github.com/openai/openducktor/pull/110",
        state: "merged",
        createdAt: "2026-03-12T12:24:09Z",
        updatedAt: "2026-03-12T12:24:09Z",
        lastSyncedAt: undefined,
        mergedAt: "2026-03-12T12:30:00Z",
        closedAt: undefined,
      },
    });

    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
      }),
    );

    expect(html).toContain("PR #110");
  });

  test("renders a detect PR button for active review statuses", () => {
    const task = createTaskCardFixture({
      id: "TASK-3",
      status: "human_review",
    });

    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
        gitProviderContext: createGitProviderContextFixture(),
        onDetectPullRequest: () => {},
      }),
    );

    expect(html).toContain("Detect PR");
    expect(html).toContain("task-details-detect-pr-button");
  });

  test("renders unlink PR and hides detect PR when a pull request is already linked", () => {
    const task = createTaskCardFixture({
      id: "TASK-3",
      status: "human_review",
      pullRequest: {
        providerId: "github",
        number: 17,
        url: "https://github.com/openai/openducktor/pull/17",
        state: "open",
        createdAt: "2026-03-12T12:24:09Z",
        updatedAt: "2026-03-12T12:24:09Z",
        lastSyncedAt: undefined,
        mergedAt: undefined,
        closedAt: undefined,
      },
    });

    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
        gitProviderContext: createGitProviderContextFixture(),
        onDetectPullRequest: () => {},
        onUnlinkPullRequest: () => {},
      }),
    );

    expect(html).toContain("PR #17");
    expect(html).toContain("Unlink PR");
    expect(html).toContain("task-details-unlink-pr-button");
    expect(html).not.toContain("task-details-detect-pr-button");
  });

  test("renders the unlinking state when PR unlink is in flight", () => {
    const task = createTaskCardFixture({
      id: "TASK-6",
      status: "human_review",
      pullRequest: {
        providerId: "github",
        number: 27,
        url: "https://github.com/openai/openducktor/pull/27",
        state: "open",
        createdAt: "2026-03-12T12:24:09Z",
        updatedAt: "2026-03-12T12:24:09Z",
        lastSyncedAt: undefined,
        mergedAt: undefined,
        closedAt: undefined,
      },
    });

    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
        onUnlinkPullRequest: () => {},
        isUnlinkingPullRequest: true,
      }),
    );

    expect(html).toContain("Unlinking PR");
    expect(html).toContain("disabled");
  });

  test("omits unlink PR for statuses that cannot manage pull requests", () => {
    const task = createTaskCardFixture({
      id: "TASK-5",
      status: "closed",
      pullRequest: {
        providerId: "github",
        number: 21,
        url: "https://github.com/openai/openducktor/pull/21",
        state: "merged",
        createdAt: "2026-03-12T12:24:09Z",
        updatedAt: "2026-03-12T12:24:09Z",
        lastSyncedAt: undefined,
        mergedAt: "2026-03-12T12:30:00Z",
        closedAt: undefined,
      },
    });

    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
        onUnlinkPullRequest: () => {},
      }),
    );

    expect(html).not.toContain("task-details-unlink-pr-button");
  });

  test("renders the detecting state when PR detection is in flight", () => {
    const task = createTaskCardFixture({
      id: "TASK-3",
      status: "human_review",
    });

    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
        gitProviderContext: createGitProviderContextFixture(),
        onDetectPullRequest: () => {},
        isDetectingPullRequest: true,
      }),
    );

    expect(html).toContain("Detecting PR");
    expect(html).toContain("disabled");
  });

  test("omits the detect PR button for non-build statuses", () => {
    const task = createTaskCardFixture({
      id: "TASK-4",
      status: "open",
    });

    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
        onDetectPullRequest: () => {},
      }),
    );

    expect(html).not.toContain("Detect PR");
    expect(html).not.toContain("task-details-detect-pr-button");
  });

  test("renders title attribute on truncated title span for hover tooltip", () => {
    const longTitle =
      "This is a very long task title that exceeds available width and should truncate";
    const task = createTaskCardFixture({
      id: "TASK-7",
      title: longTitle,
    });

    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: [],
      }),
    );

    expect(html).toContain(`title="${longTitle}"`);
  });

  test("renders task labels with the shared chip style and tag icon", () => {
    const task = createTaskCardFixture({ id: "TASK-8" });

    const html = renderToStaticMarkup(
      createElement(TaskDetailsSheetHeader, {
        task,
        taskLabels: ["frontend", "ux"],
      }),
    );

    expect(html).toContain("frontend");
    expect(html).toContain("ux");
    expect(html).toContain("lucide-tag");
  });
});
