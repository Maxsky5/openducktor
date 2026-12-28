import { describe, expect, test } from "bun:test";
import { NO_CHANGES, SCOPE_TABS } from "./replicas/mobile/ChangesScreen";
import { COMMENT_PLACEHOLDER } from "./replicas/mobile/DiffScreen";
import { feedbackTarget } from "./replicas/mobile/FeedbackChip";
import { commentRangeLabel, selectionLabel } from "./replicas/mobile/diff-comment-text";
import { QUEUE_STATUS_LABELS } from "./replicas/mobile/MessageQueue";
import {
  COMMENT,
  COMMENT_CHIP,
  HOOK,
  RANGE,
  SESSION_ACTIONS,
} from "./scenes/mobile-diff-comment/sample";
import { importProduct, readProduct } from "./test-support/product-source";

// SAFETY: diff-comment-model.ts exports this function and imports only types of the app.
const diffCommentModel = await importProduct<{
  selectionLabel: (selection: { side: "new"; startLine: number; endLine: number }) => string;
}>("apps/mobile/src/features/review/diff-comment-model.ts");
// SAFETY: queue-item-state.ts exports this function.
const { buildQueueItemView } = await importProduct<{
  buildQueueItemView: (
    entry: { submissionId: string; state: string; parts: unknown[] },
    options: {
      steerContext: {
        steerBlockedReason: string | null;
        runningTurnModel: null;
        isSessionWorking: boolean;
        foregroundTurnActive: boolean;
        isWaitingInput: boolean;
      };
      actionRuns: boolean;
      commandsOpen: boolean;
    },
  ) => { statusLabel: string };
}>("apps/mobile/src/features/composer/queue-item-state.ts");
// SAFETY: empty-diff-copy.ts exports this function.
const { emptyDiffCopy } = await importProduct<{
  emptyDiffCopy: (input: {
    targetBranch: string;
    isLoading: boolean;
    contextMode: "worktree";
    diffScope: "uncommitted";
    upstreamStatus: undefined;
  }) => { title: string };
}>("packages/frontend-core/src/git/model/empty-diff-copy.ts");
// SAFETY: review-comment-target.ts exports this function.
const { reviewCommentTarget } = await importProduct<{
  reviewCommentTarget: (filePath: string, startLine: number, endLine: number) => string;
}>("packages/frontend-core/src/drafts/review-comment-target.ts");
// SAFETY: changes-model.ts exports these options.
const { CHANGES_SCOPE_OPTIONS } = await importProduct<{
  CHANGES_SCOPE_OPTIONS: readonly { value: string; label: string }[];
}>("apps/mobile/src/features/review/changes-model.ts");
// SAFETY: work-view-links.ts exports this function, and its routes import only types.
const { buildWorkViewLinks } = await importProduct<{
  buildWorkViewLinks: (owner: { workspaceId: string; taskId: string }) => {
    key: string;
    label: string;
    icon: string;
  }[];
}>("apps/mobile/src/features/session/header/work-view-links.ts");
// SAFETY: icon-names.ts exports this map of app icons to Lucide names.
const { ICONS } = await importProduct<{ ICONS: Record<string, string> }>(
  "apps/mobile/src/ui/icon-names.ts",
);

/** The component name of a Lucide icon, such as FileDiff for file-diff. */
const lucideComponent = (name: string): string =>
  name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

describe("the work views of the mobile app copied in the replicas", () => {
  test("the queue cards show the delivery labels of the app", () => {
    for (const [state, label] of Object.entries(QUEUE_STATUS_LABELS)) {
      const view = buildQueueItemView(
        { submissionId: "message", state, parts: [] },
        {
          steerContext: {
            steerBlockedReason: null,
            runningTurnModel: null,
            isSessionWorking: true,
            foregroundTurnActive: true,
            isWaitingInput: false,
          },
          actionRuns: false,
          commandsOpen: true,
        },
      );
      expect(view.statusLabel).toBe(label);
    }
  });

  test("the diff comment flow names the lines as the app does", async () => {
    for (const [start, end] of [
      [9, 9],
      [9, 10],
    ] as const) {
      expect(selectionLabel(start, end)).toBe(
        diffCommentModel.selectionLabel({ side: "new", startLine: start, endLine: end }),
      );
    }
    expect(COMMENT.range).toBe(commentRangeLabel(RANGE.first, RANGE.last));
    expect(await readProduct("apps/mobile/src/features/review/diff-comment-flow.tsx")).toContain(
      `"${COMMENT_PLACEHOLDER}"`,
    );
  });

  test("the session menu of a task session lists the actions and the work views of the app", async () => {
    const links = buildWorkViewLinks({ workspaceId: "workspace", taskId: "task" });
    // session-header.tsx writes the other actions in its code, so the test reads it as text.
    const header = await readProduct("apps/mobile/src/features/session/header/session-header.tsx");
    const first = SESSION_ACTIONS.findIndex(({ id }) => id === links[0]?.key);
    const views = SESSION_ACTIONS.slice(first, first + links.length);
    const written = SESSION_ACTIONS.filter((action) => !views.includes(action));
    const places = written.map(({ title }) => header.indexOf(`title: "${title}"`));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(views.map(({ id, title }) => [id, title])).toEqual(
      links.map(({ key, label }) => [key, label]),
    );
    // An app icon without a Lucide name gives undefined, so the test fails on it.
    const names = links.map(({ icon }) => ICONS[icon]);
    expect(views.map(({ icon }) => icon.displayName)).toEqual(
      names.map((name) => name && lucideComponent(name)),
    );
  });

  test("Changes shows the scope tabs of the app", () => {
    const tabs: readonly { value: string; label: string }[] = SCOPE_TABS;
    expect(tabs).toEqual(CHANGES_SCOPE_OPTIONS);
  });

  test("Changes shows the empty state of the app for no uncommitted changes", () => {
    const copy = emptyDiffCopy({
      targetBranch: "main",
      isLoading: false,
      contextMode: "worktree",
      diffScope: "uncommitted",
      upstreamStatus: undefined,
    });
    expect(copy.title).toBe(NO_CHANGES);
  });

  test("the chip of a comment names its file and its lines as the app does", async () => {
    expect(COMMENT_CHIP).toEqual({
      target: reviewCommentTarget(HOOK.path, RANGE.first, RANGE.last),
      text: COMMENT.text,
    });
    expect(feedbackTarget(HOOK.path, 9, 9)).toBe(reviewCommentTarget(HOOK.path, 9, 9));
    // The composer and the sent message show the chips.
    expect(await readProduct("apps/mobile/src/features/composer/session-composer.tsx")).toContain(
      "<PendingFeedbackChips",
    );
  });
});
