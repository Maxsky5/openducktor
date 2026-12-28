import { expect, test } from "bun:test";
import type { WorkspaceSessionRefInput } from "@openducktor/contracts";
import { toInlineCommentDraftOwnerKey } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { createFeedbackFake } from "@openducktor/frontend-core/test-support/feedback-fake";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { browserAnnotationStoreOf } from "@/features/browser-annotations/browser-annotation-store";
import { buildCapture } from "@/features/browser-annotations/browser-annotation-test-support";
import {
  forgetSessionDraftPanels,
  sessionDraftPanelOwner,
} from "@/features/session-drafts/end-session-draft";
import { sessionPanelLayoutStoreOf } from "@/features/session-panels";
import { QueryProvider } from "@/test-utils/query-provider";
import { SessionMenuProvider, useSessionMenu } from "./session-menu-provider";

const WORKSPACE_ID = "ws-1";

function DiscardButton({ draftId }: { draftId: string }) {
  const { requestDiscardDraft } = useSessionMenu();
  return (
    <button
      type="button"
      onClick={() => requestDiscardDraft({ workspaceId: WORKSPACE_ID, draftId })}
    >
      Discard
    </button>
  );
}

const renderDraft = ({
  release = async () => true,
  readBusyTerminals = async () => [],
}: {
  readBusyTerminals?: () => Promise<string[]>;
  release?: () => Promise<boolean>;
} = {}) => {
  const released: WorkspaceSessionRefInput[] = [];
  const feedback = createFeedbackFake();
  const connection = createTestClientConnection({
    feedback,
    scheduleTask: () => () => {},
    forgetSessionDraftPanels,
    client: {
      workspaceSessionDraftBusyTerminals: readBusyTerminals,
      workspaceSessionDraftRelease: async ({ workspaceId, sessionId }) => {
        released.push({ workspaceId, sessionId });
        return release();
      },
    },
  });
  const drafts = connection.drafts.newWorkspaceSessions;
  const { id } = drafts.createDraft(WORKSPACE_ID);
  const draft = { workspaceId: WORKSPACE_ID, sessionId: id };
  const commentOwner = toInlineCommentDraftOwnerKey({ kind: "workspace_session", ...draft });
  if (commentOwner === null) throw new Error("Expected a comment owner.");
  const comments = connection.drafts.inlineComments.getState;
  const panels = sessionPanelLayoutStoreOf(connection);
  panels.setRightOpen(sessionDraftPanelOwner(draft), true);
  const view = render(
    <MemoryRouter>
      <QueryProvider connection={connection}>
        <SessionMenuProvider>
          <DiscardButton draftId={id} />
        </SessionMenuProvider>
      </QueryProvider>
    </MemoryRouter>,
  );
  return {
    view,
    draft,
    drafts,
    released,
    feedback,
    addComment: () =>
      comments().addDraft(commentOwner, {
        filePath: "README.md",
        diffScope: "uncommitted",
        startLine: 1,
        endLine: 1,
        side: "new",
        text: "Say why.",
        codeContext: [],
      }),
    addAnnotation: () =>
      browserAnnotationStoreOf(connection).getState().addAnnotation(commentOwner, {
        capture: buildCapture(),
        comment: "Make it blue",
        includeScreenshot: false,
      }),
    commentCount: () => comments().getDraftCount(commentOwner),
    isRightOpen: () => panels.readPanels(sessionDraftPanelOwner(draft)).right,
    clickDiscard: () =>
      act(async () => {
        fireEvent.click(view.getByRole("button", { name: "Discard" }));
      }),
  };
};

test("a draft without unsaved work ends at once and closes its tools", async () => {
  const app = renderDraft();
  app.drafts.setToolItems(app.draft.sessionId, "terminal", new Set(["terminal-1"]));
  await app.clickDiscard();
  expect(app.view.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(app.drafts.getDraft(app.draft.sessionId)).toBeNull());
  expect(app.released).toEqual([app.draft]);
  expect(app.isRightOpen()).toBeNull();
  app.view.unmount();
});

test("the question names the lost comment, Cancel keeps the draft, and Discard removes it", async () => {
  const app = renderDraft();
  app.addComment();
  await app.clickDiscard();
  app.view.getByText("This removes 1 pending diff comment.");
  await act(async () => {
    fireEvent.click(app.view.getByRole("button", { name: "Cancel" }));
  });
  expect(app.released).toEqual([]);
  expect(app.commentCount()).toBe(1);

  await waitFor(() => expect(app.view.queryByRole("dialog")).toBeNull());
  await app.clickDiscard();
  await act(async () => {
    fireEvent.click(app.view.getByRole("button", { name: "Discard draft" }));
  });
  await waitFor(() => expect(app.view.queryByRole("dialog")).toBeNull());
  expect(app.drafts.getDraft(app.draft.sessionId)).toBeNull();
  expect(app.commentCount()).toBe(0);
  expect(app.isRightOpen()).toBeNull();
  app.view.unmount();
});

test("the question names a lost page annotation", async () => {
  const app = renderDraft();
  app.addAnnotation();
  await app.clickDiscard();
  app.view.getByText("This removes 1 pending page annotation.");
  expect(app.released).toEqual([]);
  app.view.unmount();
});

test("a busy terminal that reports no command opens the question", async () => {
  const app = renderDraft({ readBusyTerminals: async () => ["terminal-1"] });
  await app.clickDiscard();
  await app.view.findByText("This stops 1 running command.");
  expect(app.released).toEqual([]);
  app.view.unmount();
});

test("a failed terminal check keeps the draft and its tools", async () => {
  const app = renderDraft({
    readBusyTerminals: async () => {
      throw new Error("The process list is not available.");
    },
  });
  await app.clickDiscard();
  await waitFor(() =>
    expect(app.feedback.shownOf("error")[0]).toMatchObject({
      message: "Could not discard the draft",
      options: { description: "The process list is not available." },
    }),
  );
  expect(app.released).toEqual([]);
  expect(app.drafts.getDraft(app.draft.sessionId)).not.toBeNull();
  app.view.unmount();
});

test("a terminal that cannot close keeps the draft, and the question shows why", async () => {
  const app = renderDraft({
    release: async () => {
      throw new Error("The terminal did not stop.");
    },
  });
  app.addComment();
  await app.clickDiscard();
  await act(async () => {
    fireEvent.click(app.view.getByRole("button", { name: "Discard draft" }));
  });
  const alert = await app.view.findByRole("alert");
  expect(alert.textContent).toBe("Could not discard the draft: The terminal did not stop.");
  expect(app.drafts.getDraft(app.draft.sessionId)).not.toBeNull();
  expect(app.commentCount()).toBe(1);
  expect(app.isRightOpen()).toBe(true);
  app.view.unmount();
});

test("a draft whose session already exists leaves the list and keeps the tools of the session", async () => {
  const app = renderDraft({ release: async () => false });
  await app.clickDiscard();
  await waitFor(() => expect(app.drafts.getDraft(app.draft.sessionId)).toBeNull());
  expect(app.isRightOpen()).toBe(true);
  app.view.unmount();
});
