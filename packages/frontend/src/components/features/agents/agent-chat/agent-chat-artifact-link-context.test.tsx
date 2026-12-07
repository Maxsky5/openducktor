import { workspaceRefFixture } from "@openducktor/frontend-core/test-support/workspace-ref-fixture";
import { expect, mock, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import type { TaskArtifactCollection } from "@openducktor/contracts";
import { artifactQueryKeys } from "@openducktor/frontend-core/queries/artifacts";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import type { PropsWithChildren } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  type ChatArtifactLinkOwner,
  useChatArtifactLinkAction,
} from "./agent-chat-artifact-link-context";
import { ChatArtifactLinkProvider } from "./agent-chat-artifact-link-provider";

const createCollection = (): TaskArtifactCollection => ({
  canManageFree: false,
  artifacts: [
    {
      classification: "free",
      artifactId: "another-artifact",
      taskId: "task-1",
      code: "other",
      name: "Notes",
      revision: 1,
      updatedAt: null,
      fileName: "other.txt",
      mediaType: "text/plain",
      byteSize: 5,
    },
    {
      classification: "free",
      artifactId: "internal-artifact-id",
      taskId: "task-1",
      code: "notes",
      name: "Notes",
      revision: 2,
      updatedAt: null,
      fileName: "notes.txt",
      mediaType: "text/plain",
      byteSize: 5,
    },
  ],
});

for (const cached of [true, false]) {
  test(`artifact links resolve the exact code without edit permission; cached=${cached}`, async () => {
    const list = mock(async () => createCollection());
    const connection = createTestClientConnection({ client: { taskArtifactsList: list } });
    const client = connection.queryClient;
    if (cached) {
      client.setQueryData(
        artifactQueryKeys.collection(workspaceRefFixture("/repo"), "task-1"),
        createCollection(),
      );
    }
    const showArtifact = mock<ChatArtifactLinkOwner["showArtifact"]>(() => {});
    const view = renderHook(useChatArtifactLinkAction, {
      wrapper: ({ children }: PropsWithChildren) => (
        <QueryProvider connection={connection}>
          <ChatArtifactLinkProvider
            owner={{
              workspaceId: "workspace-1",
              repoPath: "/repo",
              taskId: "task-1",
              ownerKey: "session-1",
              showArtifact,
            }}
          >
            {children}
          </ChatArtifactLinkProvider>
        </QueryProvider>
      ),
    });
    try {
      expect(list).not.toHaveBeenCalled();
      await act(async () =>
        view.result.current?.({ taskId: "task-1", code: "notes", classification: "free" }),
      );
      expect(showArtifact.mock.calls).toEqual([
        [{ kind: "artifact", artifactId: "internal-artifact-id" }],
      ]);
      expect(list).toHaveBeenCalledTimes(cached ? 0 : 1);
    } finally {
      view.unmount();
      client.clear();
    }
  });
}

for (const failure of ["task-mismatch", "removed", "read-failed"] as const) {
  test(`artifact links expose ${failure} without selecting another artifact`, async () => {
    const list = mock(async () => {
      throw new Error("Artifact metadata is unavailable.");
    });
    const connection = createTestClientConnection({ client: { taskArtifactsList: list } });
    const client = connection.queryClient;
    if (failure !== "read-failed") {
      const collection = createCollection();
      if (failure === "removed") collection.artifacts.splice(1, 1);
      client.setQueryData(
        artifactQueryKeys.collection(workspaceRefFixture("/repo"), "task-1"),
        collection,
      );
    }
    const showArtifact = mock<ChatArtifactLinkOwner["showArtifact"]>(() => {});
    const view = renderHook(useChatArtifactLinkAction, {
      wrapper: ({ children }: PropsWithChildren) => (
        <QueryProvider connection={connection}>
          <ChatArtifactLinkProvider
            owner={{
              workspaceId: "workspace-1",
              repoPath: "/repo",
              taskId: "task-1",
              ownerKey: "session-1",
              showArtifact,
            }}
          >
            {children}
          </ChatArtifactLinkProvider>
        </QueryProvider>
      ),
    });
    try {
      let error: unknown;
      await act(async () => {
        try {
          await view.result.current?.({
            taskId: failure === "task-mismatch" ? "task-2" : "task-1",
            code: "notes",
            classification: "free",
          });
        } catch (cause) {
          error = cause;
        }
      });
      const messages = {
        "task-mismatch": "This artifact belongs to another task. Open that task to view it.",
        removed: "This artifact is no longer available. Open the Artifacts panel to review it.",
        "read-failed": "Artifact metadata is unavailable.",
      };
      expect(error).toEqual(new Error(messages[failure]));
      expect(showArtifact).not.toHaveBeenCalled();
      expect(list).toHaveBeenCalledTimes(failure === "read-failed" ? 1 : 0);
    } finally {
      view.unmount();
      client.clear();
    }
  });
}

for (const departure of ["session", "task", "repository", "close"] as const) {
  for (const fails of [false, true]) {
    test(`late artifact resolution has no effect after ${departure}; fails=${fails}`, async () => {
      const deferred = Promise.withResolvers<TaskArtifactCollection>();
      const connection = createTestClientConnection({
        client: { taskArtifactsList: () => deferred.promise },
      });
      const client = connection.queryClient;
      const showArtifact = mock<ChatArtifactLinkOwner["showArtifact"]>(() => {});
      let owner: ChatArtifactLinkOwner = {
        workspaceId: "workspace-1",
        repoPath: "/repo",
        taskId: "task-1",
        ownerKey: "session-1",
        showArtifact,
      };
      const view = renderHook(useChatArtifactLinkAction, {
        wrapper: ({ children }: PropsWithChildren) => (
          <QueryProvider connection={connection}>
            <ChatArtifactLinkProvider owner={owner}>{children}</ChatArtifactLinkProvider>
          </QueryProvider>
        ),
      });
      try {
        const open = view.result.current?.({
          taskId: "task-1",
          code: "notes",
          classification: "free",
        });
        if (departure === "close") view.unmount();
        else {
          owner = { ...owner };
          if (departure === "session") owner.ownerKey = "session-2";
          if (departure === "task") owner.taskId = "task-2";
          if (departure === "repository") owner.repoPath = "/another-repo";
          view.rerender();
        }
        await act(async () => {
          if (fails) deferred.reject(new Error("Old artifact read failed."));
          else deferred.resolve(createCollection());
          await open;
        });
        expect(showArtifact).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        client.clear();
      }
    });
  }
}

test("a workflow artifact link opens its code without a read", async () => {
  const list = mock(async () => createCollection());
  const connection = createTestClientConnection({ client: { taskArtifactsList: list } });
  const showArtifact = mock<ChatArtifactLinkOwner["showArtifact"]>(() => {});
  const view = renderHook(useChatArtifactLinkAction, {
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryProvider connection={connection}>
        <ChatArtifactLinkProvider
          owner={{
            workspaceId: "workspace-1",
            repoPath: "/repo",
            taskId: "task-1",
            ownerKey: "session-1",
            showArtifact,
          }}
        >
          {children}
        </ChatArtifactLinkProvider>
      </QueryProvider>
    ),
  });
  try {
    await act(async () =>
      view.result.current?.({ taskId: "task-1", code: "plan", classification: "workflow" }),
    );
    expect(showArtifact.mock.calls).toEqual([[{ kind: "workflow", code: "plan" }]]);
    expect(list).not.toHaveBeenCalled();
  } finally {
    view.unmount();
  }
});

test("artifact navigation stays absent outside its task provider", () => {
  const view = renderHook(useChatArtifactLinkAction);
  try {
    expect(view.result.current).toBeNull();
  } finally {
    view.unmount();
  }
});

test("a pending artifact read uses the current panel action for the same owner", async () => {
  const deferred = Promise.withResolvers<TaskArtifactCollection>();
  const connection = createTestClientConnection({
    client: { taskArtifactsList: () => deferred.promise },
  });
  const previousAction = mock<ChatArtifactLinkOwner["showArtifact"]>(() => {});
  const currentAction = mock<ChatArtifactLinkOwner["showArtifact"]>(() => {});
  let showArtifact = previousAction;
  const view = renderHook(useChatArtifactLinkAction, {
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryProvider connection={connection}>
        <ChatArtifactLinkProvider
          owner={{
            workspaceId: "workspace-1",
            repoPath: "/repo",
            taskId: "task-1",
            ownerKey: "session-1",
            showArtifact,
          }}
        >
          {children}
        </ChatArtifactLinkProvider>
      </QueryProvider>
    ),
  });
  try {
    const open = view.result.current?.({ taskId: "task-1", code: "notes", classification: "free" });
    showArtifact = currentAction;
    view.rerender();
    await act(async () => {
      deferred.resolve(createCollection());
      await open;
    });
    expect(previousAction).not.toHaveBeenCalled();
    expect(currentAction.mock.calls).toEqual([
      [{ kind: "artifact", artifactId: "internal-artifact-id" }],
    ]);
  } finally {
    view.unmount();
    connection.queryClient.clear();
  }
});
