import "../test-support/dom-environment";
import { expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { ClientConnectionProvider } from "../connection/client-connection-react";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { createTextSegment } from "./agent-chat-composer-draft";
import {
  useWorkspaceSessionDraftOptions,
  useWorkspaceSessionDraftRefs,
} from "./use-new-workspace-session-drafts";

test("typing in a draft renders no reader of its options or of the draft list", async () => {
  const connection = createTestClientConnection({ scheduleTask: () => () => {} });
  const drafts = connection.drafts.newWorkspaceSessions;
  const { id } = drafts.createDraft("workspace");
  let renders = 0;
  const { result, unmount } = renderHook(
    () => {
      renders += 1;
      return {
        options: useWorkspaceSessionDraftOptions("workspace", id),
        otherWorkspace: useWorkspaceSessionDraftOptions("other", id),
        refs: useWorkspaceSessionDraftRefs(),
      };
    },
    {
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
  expect(result.current.otherWorkspace).toBeNull();
  expect(result.current.refs).toEqual([{ workspaceId: "workspace", sessionId: id }]);

  const rendersBefore = renders;
  act(() => {
    drafts.updateComposer(id, { segments: [createTextSegment("Hi", "text-1")], attachments: [] });
  });
  expect(drafts.getDraft(id)?.lifecycle).toBe("retained");
  expect(renders).toBe(rendersBefore);

  act(() => {
    drafts.updateOptions(id, { location: "local_worktree" });
  });
  expect(result.current.options?.location).toBe("local_worktree");
  unmount();
  await connection.dispose();
});
