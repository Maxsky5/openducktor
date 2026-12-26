import { expect, spyOn, test } from "bun:test";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { sessionCommentOwnerKey } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import type { TerminalTab } from "@openducktor/frontend-core/terminals/terminal-presentation-state";
import type { TerminalSessionsModel } from "@openducktor/frontend-core/terminals/use-terminals";
import { act, renderHook } from "@testing-library/react";
import { browserAnnotationStoreOf } from "@/features/browser-annotations/browser-annotation-store";
import { buildCapture } from "@/features/browser-annotations/browser-annotation-test-support";
import { sessionPanelOwnerKey } from "@/features/session-panels";
import { terminalTab } from "@/features/session-panels/session-panels-test-harness";
import {
  createSessionPanelBrowserFixture,
  createTerminalSessionsFixture,
} from "@/test-utils/session-panel-fixtures";
import { sessionDraftPanelOwner } from "./end-session-draft";
import { useSessionDraftToolItems } from "./use-session-draft-tool-items";

const renderDraftTools = (initialTerminals: Partial<TerminalSessionsModel>) => {
  const connection = createTestClientConnection();
  const drafts = connection.drafts.newWorkspaceSessions;
  const draft = { workspaceId: "ws-1", sessionId: drafts.createDraft("ws-1").id };
  const releaseView = drafts.attachDraftView(draft.sessionId);
  const scopeKey = sessionPanelOwnerKey(sessionDraftPanelOwner(draft));
  const browser = createSessionPanelBrowserFixture({ scopeKey });
  const files: [] = [];
  const view = renderHook(
    ({ terminals }: { terminals: Partial<TerminalSessionsModel> }) =>
      useSessionDraftToolItems({
        draft: sessionDraftPanelOwner(draft),
        terminals: createTerminalSessionsFixture({ scopeKey, ...terminals }),
        browser,
        openFiles: files,
      }),
    {
      initialProps: { terminals: initialTerminals },
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
  const comments = connection.drafts.inlineComments.getState();
  const annotations = browserAnnotationStoreOf(connection).getState();
  const itemOwnerKey = sessionCommentOwnerKey(draft);
  return {
    addComment: () => {
      let id = "";
      act(() => {
        id = comments.addDraft(itemOwnerKey, {
          filePath: "README.md",
          diffScope: "uncommitted",
          startLine: 1,
          endLine: 1,
          side: "new",
          text: "Say why.",
          codeContext: [],
        });
      });
      return id;
    },
    editComment: (id: string) =>
      act(() => comments.updateDraft(itemOwnerKey, id, "Say why, with an example.")),
    updatedAt: () => drafts.getDraft(draft.sessionId)?.updatedAt,
    addAnnotation: () => {
      let id = "";
      act(() => {
        id = annotations.addAnnotation(itemOwnerKey, {
          capture: buildCapture(),
          comment: "Make it blue",
          includeScreenshot: false,
        }).id;
      });
      return id;
    },
    removeAnnotation: (id: string) => act(() => annotations.removeAnnotation(itemOwnerKey, id)),
    setTerminals: (terminals: Partial<TerminalSessionsModel>) => view.rerender({ terminals }),
    lifecycle: () => drafts.getDraft(draft.sessionId)?.lifecycle,
    dispose: async () => {
      view.unmount();
      releaseView();
      await connection.dispose();
    },
  };
};

test("a terminal holds the draft until it closes", async () => {
  const page = renderDraftTools({ tabs: [terminalTab("terminal-1")] });
  expect(page.lifecycle()).toBe("retained");
  page.setTerminals({ tabs: [] });
  expect(page.lifecycle()).toBe("untouched");
  await page.dispose();
});

test("a page annotation holds the draft, also after its page closed", async () => {
  const page = renderDraftTools({ tabs: [] });
  expect(page.lifecycle()).toBe("untouched");
  const id = page.addAnnotation();
  expect(page.lifecycle()).toBe("retained");
  page.removeAnnotation(id);
  expect(page.lifecycle()).toBe("untouched");
  await page.dispose();
});

test("an edit of a diff comment restarts the expiry of the draft", async () => {
  const page = renderDraftTools({ tabs: [] });
  const id = page.addComment();
  const addedAt = page.updatedAt() ?? 0;
  const later = spyOn(Date.prototype, "getTime").mockReturnValue(addedAt + 60_000);
  try {
    page.editComment(id);
  } finally {
    later.mockRestore();
  }
  expect(page.updatedAt()).toBe(addedAt + 60_000);
  await page.dispose();
});

test("a terminal list that is not current does not change the draft", async () => {
  const page = renderDraftTools({ tabs: [terminalTab("terminal-1")] });
  page.setTerminals({ tabs: [], isSynced: false });
  expect(page.lifecycle()).toBe("retained");
  // The list still belongs to the session that the page showed before.
  page.setTerminals({ tabs: [], scopeKey: "other" });
  expect(page.lifecycle()).toBe("retained");
  await page.dispose();
});

test("a terminal that could not start does not hold the draft", async () => {
  const failed: TerminalTab = {
    tabId: "tab:terminal-1",
    terminalId: null,
    summary: null,
    label: "/repo",
    actionId: null,
    error: "The shell did not start.",
    outcomeUnknown: false,
    requestState: "creation_failed",
  };
  const page = renderDraftTools({ tabs: [failed] });
  expect(page.lifecycle()).toBe("untouched");
  await page.dispose();
});
