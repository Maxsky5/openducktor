import "../test-support/dom-environment";
import { expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { NO_PROJECT_WORKSPACE_ID, REMOTE_NO_PROJECT_CAPABILITY } from "@openducktor/contracts";
import { ClientConnectionProvider } from "../connection/client-connection-react";
import { createTextSegment } from "../drafts/agent-chat-composer-draft";
import { usePruneRemovedWorkspaceDrafts } from "../drafts/use-new-workspace-session-drafts";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import { useSessionListWorkspaces, useSessionWorkspaceChoices } from "./use-no-project";
import { UNUSED_NO_PROJECT_WORKSPACE } from "./workspace-functions";

const repo = { ...UNUSED_NO_PROJECT_WORKSPACE, workspaceId: "repo", workspaceName: "Repo" };
const listed = { ...UNUSED_NO_PROJECT_WORKSPACE, isActive: true };

const setup = (hostRunsNoProject = true) => {
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: (capability) =>
        capability !== REMOTE_NO_PROJECT_CAPABILITY || hostRunsNoProject,
    }),
    scheduleTask: () => () => {},
  });
  const wrapper = ({ children }: React.PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
  );
  return { connection, wrapper };
};

test("a new session can use No project before its first use, and once after it", () => {
  const { wrapper } = setup();
  const { result, rerender } = renderHook(useSessionWorkspaceChoices, {
    initialProps: [repo],
    wrapper,
  });
  expect(result.current).toEqual([repo, UNUSED_NO_PROJECT_WORKSPACE]);
  rerender([listed, repo]);
  expect(result.current).toEqual([listed, repo]);
});

test("a client does not offer No project on a host that does not run it", () => {
  const { wrapper } = setup(false);
  const { result } = renderHook(() => useSessionWorkspaceChoices([repo]), { wrapper });
  expect(result.current).toEqual([repo]);
});

test("a No project draft stays and shows in the session list before the first use", () => {
  const { connection, wrapper } = setup();
  const workspaces = [repo];
  const { result } = renderHook(
    () => {
      usePruneRemovedWorkspaceDrafts({
        workspaceRecordsAreCurrent: true,
        openWorkspaceIds: ["repo"],
        closedWorkspaceIds: [],
      });
      return useSessionListWorkspaces(workspaces);
    },
    { wrapper },
  );
  expect(result.current).toBe(workspaces);
  const store = connection.drafts.newWorkspaceSessions;
  act(() => {
    const { id } = store.createDraft(NO_PROJECT_WORKSPACE_ID);
    store.updateComposer(id, { segments: [createTextSegment("Hi", "text-1")], attachments: [] });
  });
  expect(store.getSnapshot()).toHaveLength(1);
  expect(result.current.map(({ workspaceId }) => workspaceId)).toEqual([
    "repo",
    NO_PROJECT_WORKSPACE_ID,
  ]);
});
