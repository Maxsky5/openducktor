import "../test-support/dom-environment";
import { expect, test } from "bun:test";
import type {
  BackgroundOperationSnapshot,
  FailedBackgroundOperation,
  WorkspaceSession,
} from "@openducktor/contracts";
import { HostChannelRequestError, hostChannelInvokeError } from "@openducktor/host-client/channel";
import { useQuery } from "@tanstack/react-query";
import { ClientConnectionProvider } from "../connection/client-connection-react";
import { useWorkspaceSessionBranch } from "../git/workspace-session/use-workspace-session-branch";
import type { ArchiveFileDraft } from "../operations/background-operation-store";
import { filesystemQueryKeys, workspaceTextFileQueryOptions } from "../queries/filesystem";
import { gitQueryKeys, worktreeBranchQueryOptions } from "../queries/git";
import { workspaceSessionQueryKeys } from "../queries/workspace-sessions";
import { createHookHarness } from "../test-support/react-hook-harness";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import {
  workspaceSessionRecord,
  worktreeExecutionTarget,
} from "../test-support/workspace-session-fixtures";
import {
  useArchiveWorkspaceSession,
  useArchiveWorkspaceSessionKeepingWorktree,
  useWorkspaceSessionClosing,
} from "./use-archive-workspace-session";
import { TEST_RUNNER_ID, testWorkspaceCheckout } from "../test-support/runner-fixture";

const visibility = { isHidden: () => false, subscribe: () => () => {} };

test("archive from another device pauses the open chat until it leaves or the operation fails", async () => {
  let receive:
    | Parameters<
        ReturnType<typeof createTestHostConnection>["subscribeBackgroundOperationProgress"]
      >[0]
    | undefined;
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      subscribeBackgroundOperationProgress: async (listener) => {
        receive = listener;
        return () => {
          receive = undefined;
        };
      },
    }),
  });
  const harness = createHookHarness<string, boolean>(
    (id: string) => useWorkspaceSessionClosing("workspace", id),
    "chat",
    {
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
  const progress = {
    workspace: { workspaceId: "workspace" },
    hostInstanceId: "host",
    target: { kind: "chat", sessionId: "chat" },
    operationId: "other-device",
    phase: "running",
    revision: 1,
    steps: [],
  } satisfies BackgroundOperationSnapshot;
  const emit = (payload: BackgroundOperationSnapshot) =>
    harness.run(() =>
      receive?.({ channel: "openducktor://background-operation-progress", payload }),
    );
  try {
    await harness.mount();
    await emit({ ...progress, workspace: { workspaceId: "elsewhere" } });
    expect(harness.getLatest()).toBe(false);
    await emit(progress);
    expect(harness.getLatest()).toBe(true);
    await emit({
      ...progress,
      phase: "failed",
      revision: 2,
      failure: {
        stage: "session",
        code: "cleanup_failed",
        message: "Could not stop",
        nextAction: "Stop the chat",
      },
    });
    expect(harness.getLatest()).toBe(false);
    const retry = { ...progress, operationId: "retry" };
    await emit(retry);
    await emit({ ...retry, phase: "succeeded", revision: 2 });
    expect(harness.getLatest()).toBe(true);
    await harness.update("other");
    expect(harness.getLatest()).toBe(false);
    await harness.update("chat");
    expect(harness.getLatest()).toBe(false);
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});

test.each(["event first", "reply first", "dismissed before event"] as const)(
  "clears both checkout paths once for archive success (%s)",
  async (delivery) => {
    const workspace = { workspaceId: "workspace-1" };
    const path = "/worktrees/chat";
    const alias = "/aliases/chat";
    const target = { kind: "chat", sessionId: "chat" } as const;
    const reply = Promise.withResolvers<WorkspaceSession>();
    const dispatched = Promise.withResolvers<string>();
    let receive:
      | Parameters<
          ReturnType<typeof createTestHostConnection>["subscribeBackgroundOperationProgress"]
        >[0]
      | undefined;
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        client: {
          workspaceSessionArchive: (_input, tracking) => {
            if (!tracking) throw new Error("Archive did not request progress");
            dispatched.resolve(tracking.operationId);
            return reply.promise;
          },
        },
        subscribeBackgroundOperationProgress: async (listener) => {
          receive = listener;
          return () => {};
        },
      }),
    });
    const { backgroundOperations, queryClient } = connection;
    const pathKey = filesystemQueryKeys.tree(TEST_RUNNER_ID, path);
    const aliasKey = filesystemQueryKeys.tree(TEST_RUNNER_ID, alias);
    queryClient.setQueryData(pathKey, "cached worktree");
    queryClient.setQueryData(aliasKey, "cached alias");
    const harness = createHookHarness(
      () => useArchiveWorkspaceSession(workspace.workspaceId, target.sessionId),
      undefined,
      {
        wrapper: ({ children }) => (
          <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
        ),
      },
    );
    let archived: Promise<boolean> | undefined;
    try {
      await harness.mount();
      await harness.run((archive) => {
        archived = archive.submit(
          {
            ...workspace,
            runnerId: TEST_RUNNER_ID,
            sessionId: target.sessionId,
            confirmStop: true,
            removeWorktree: true,
            worktreeConfirmation: { workingDirectory: alias, branchName: "chat-branch" },
          },
          { workspaceLabel: "Workspace", targetLabel: "Chat" },
        );
      });
      const operationId = await dispatched.promise;
      const snapshot = {
        operationId,
        hostInstanceId: "host",
        workspace,
        target,
        phase: "succeeded",
        revision: 4,
        steps: [
          {
            id: "worktrees",
            label: "Remove worktree",
            state: "completed",
            details: [],
            resources: [{ kind: "worktree", value: path, state: "removed" }],
          },
        ],
      } satisfies BackgroundOperationSnapshot;
      const emit = (revision: number) =>
        receive?.({
          channel: "openducktor://background-operation-progress",
          payload: { ...snapshot, revision },
        });
      const resolveReply = () =>
        reply.resolve(
          workspaceSessionRecord(target.sessionId, {
            archivedAt: 2000,
            executionTarget: {
              ...worktreeExecutionTarget({ worktreeState: "removed" }),
              workingDirectory: alias,
            },
          }),
        );
      await harness.run(delivery === "event first" ? () => emit(4) : resolveReply);
      expect(queryClient.getQueryData(aliasKey)).toBeUndefined();
      queryClient.setQueryData(aliasKey, "new alias read");
      if (delivery === "dismissed before event") {
        await harness.run(() => backgroundOperations.dismissToast(operationId));
        expect(backgroundOperations.getSnapshot()[0]?.toastDismissed).toBe(true);
      }
      await harness.run(delivery === "event first" ? resolveReply : () => emit(4));
      expect(queryClient.getQueryData(pathKey)).toBeUndefined();
      expect(queryClient.getQueryData(aliasKey)).toBe("new alias read");
      queryClient.setQueryData(pathKey, "new worktree read");
      await harness.run(() => emit(5));
      expect(queryClient.getQueryData(pathKey)).toBe("new worktree read");
      expect(queryClient.getQueryData(aliasKey)).toBe("new alias read");
      expect(await archived).toBe(true);
    } finally {
      await harness.unmount();
      await connection.dispose();
      queryClient.clear();
    }
  },
);

test.each(["failure reply", "event after a lost reply"] as const)(
  "clears the removed checkout and its alias after an archive %s",
  async (delivery) => {
    const workspace = { workspaceId: "workspace-1" };
    const checkout = testWorkspaceCheckout("/repo", workspace.workspaceId);
    const path = "/worktrees/chat";
    const alias = "/aliases/chat";
    const sessionId = "chat";
    const target = { kind: "chat", sessionId } as const;
    const record = workspaceSessionRecord(sessionId, {
      executionTarget: { ...worktreeExecutionTarget(), workingDirectory: alias },
    });
    const file = workspaceTextFileQueryOptions(TEST_RUNNER_ID, alias, "note.txt", {
      kind: "chat",
      session: { workspaceId: workspace.workspaceId, sessionId },
    });
    const draft: ArchiveFileDraft = {
      fileId: "note.txt",
      contents: "unsaved edit",
      branch: "branch:chat-branch",
      baseline: {
        kind: "text",
        rootPath: alias,
        relativePath: "note.txt",
        contents: "saved",
        size: 5,
        mtimeMs: null,
        revision: "saved-revision",
      },
    };
    const reply = Promise.withResolvers<never>();
    const dispatched = Promise.withResolvers<string>();
    type ProgressListener = Parameters<
      ReturnType<typeof createTestHostConnection>["subscribeBackgroundOperationProgress"]
    >[0];
    let receive: ProgressListener | undefined;
    let removed = false;
    const missing = new Error("The worktree directory is gone");
    const currentBranch = { name: "chat-branch", detached: false };
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        client: {
          gitGetCurrentBranch: async () => {
            if (removed) throw missing;
            return currentBranch;
          },
          filesystemReadTextFile: async () => {
            if (removed) throw missing;
            return draft.baseline;
          },
          workspaceSessionArchive: (_input, tracking) => {
            if (!tracking) throw new Error("Archive did not request progress");
            dispatched.resolve(tracking.operationId);
            return reply.promise;
          },
        },
        subscribeBackgroundOperationProgress: async (listener) => {
          receive = listener;
          return () => {};
        },
      }),
    });
    const { queryClient } = connection;
    const activeChatsKey = workspaceSessionQueryKeys.list(workspace.workspaceId, false);
    const removedPathBranch = gitQueryKeys.worktreeBranch(checkout, path);
    const removedPathTree = filesystemQueryKeys.tree(TEST_RUNNER_ID, path);
    const otherBranch = gitQueryKeys.worktreeBranch(checkout, "/worktrees/other");
    queryClient.setQueryData(activeChatsKey, [record]);
    queryClient.setQueryData(removedPathBranch, currentBranch);
    queryClient.setQueryData(removedPathTree, { entries: [] });
    queryClient.setQueryData(otherBranch, { name: "other", detached: false });
    await queryClient.ensureQueryData(worktreeBranchQueryOptions(checkout, alias));
    await queryClient.ensureQueryData(file);

    const harness = createHookHarness(
      () => ({
        archive: useArchiveWorkspaceSession(workspace.workspaceId, sessionId),
        branch: useWorkspaceSessionBranch({
          repo: checkout,
          workingDirectory: alias,
          isWorktree: true,
          isSwitchingBranch: false,
          activeBranch: null,
          visibility,
        }),
        file: useQuery(file),
      }),
      undefined,
      {
        wrapper: ({ children }) => (
          <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
        ),
      },
    );

    try {
      await harness.mount();
      expect(harness.getLatest().branch.currentBranch).toEqual(currentBranch);
      expect(harness.getLatest().file.data?.kind).toBe("text");
      let operationId = "";
      await harness.run(async ({ archive }) => {
        archive.submit(
          {
            ...workspace,
            runnerId: TEST_RUNNER_ID,
            sessionId,
            confirmStop: true,
            removeWorktree: true,
            worktreeConfirmation: { workingDirectory: alias, branchName: "chat-branch" },
          },
          { workspaceLabel: "Workspace", targetLabel: "Chat" },
          [draft],
        );
        operationId = await dispatched.promise;
      });

      const snapshot = {
        operationId,
        hostInstanceId: "host",
        workspace,
        target,
        revision: 4,
        phase: "failed",
        failure: {
          stage: "branches",
          code: "cleanup_failed",
          message: "Branch deletion failed",
          nextAction: "Check the branch",
        },
        steps: [
          {
            id: "worktrees",
            label: "Remove worktree",
            state: "completed",
            details: [],
            resources: [{ kind: "worktree", value: path, state: "removed" }],
          },
        ],
      } satisfies FailedBackgroundOperation;
      if (delivery === "event after a lost reply") {
        await harness.run(() => reply.reject(new Error("Reply lost")));
        expect(connection.backgroundOperations.getSnapshot()[0]?.phase).toBe("unconfirmed");
        expect(harness.getLatest().branch.currentBranch).toEqual(currentBranch);
      }
      removed = true;
      await harness.run(() => {
        if (delivery === "failure reply") {
          reply.reject(
            hostChannelInvokeError(
              new HostChannelRequestError({
                kind: "host",
                response: { operationProgress: snapshot },
              }),
            ),
          );
        } else {
          receive?.({ channel: "openducktor://background-operation-progress", payload: snapshot });
        }
      });
      expect(queryClient.getQueryData(removedPathBranch)).toBeUndefined();
      expect(queryClient.getQueryData(removedPathTree)).toBeUndefined();
      await harness.waitFor(({ branch, file }) => branch.worktreeBranch.isError && file.isError);
      const view = harness.getLatest();
      expect(view.branch.currentBranch).toBeNull();
      expect(view.branch.previewBranch).toBeNull();
      expect(view.branch.worktreeBranch.data).toBeUndefined();
      expect(view.file.data).toBeUndefined();
      expect(queryClient.getQueryData(otherBranch)).toEqual({ name: "other", detached: false });
      expect(queryClient.getQueryData(activeChatsKey)).toEqual([record]);
      expect(
        connection.backgroundOperations.getArchiveDraft(
          workspace.workspaceId,
          sessionId,
          draft.fileId,
        ),
      ).toEqual(draft);
    } finally {
      await harness.unmount();
      connection.backgroundOperations.dispose();
      queryClient.clear();
    }
  },
);

test("useArchiveWorkspaceSessionKeepingWorktree archives with removeWorktree false and preserves drafts", async () => {
  const workspace = { workspaceId: "workspace-1" };
  const sessionId = "chat-keep";
  const record = workspaceSessionRecord(sessionId, {
    executionTarget: worktreeExecutionTarget({ worktreeState: "present" }),
  });
  const draft: ArchiveFileDraft = {
    fileId: "notes.md",
    contents: "unsaved text",
    branch: "odt/chat",
    baseline: {
      kind: "text",
      rootPath: "/worktrees/chat-keep",
      relativePath: "notes.md",
      contents: "saved",
      size: 5,
      mtimeMs: null,
      revision: "rev-1",
    },
  };
  const editedDraft: ArchiveFileDraft = {
    ...draft,
    fileId: "edited-during-archive.md",
    contents: "typed while archiving",
    baseline: {
      ...draft.baseline,
      relativePath: "edited-during-archive.md",
    },
  };
  const archiveInputs: Array<{ workspaceId: string; sessionId: string; removeWorktree: boolean }> =
    [];
  let connection: ReturnType<typeof createTestClientConnection>;
  connection = createTestClientConnection({
    client: {
      workspaceSessionArchive: async (input) => {
        archiveInputs.push({
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          removeWorktree: input.removeWorktree,
        });
        if (input.removeWorktree) {
          connection.backgroundOperations.replaceArchiveDraft(
            workspace.workspaceId,
            sessionId,
            null,
            editedDraft,
          );
          throw hostChannelInvokeError(
            new HostChannelRequestError({
              kind: "host",
              response: { message: "EBUSY" },
            }),
          );
        }
        return { ...record, archivedAt: 3000 };
      },
    },
  });
  const { queryClient } = connection;
  const activeKey = workspaceSessionQueryKeys.list(workspace.workspaceId, false);
  const archivedKey = workspaceSessionQueryKeys.list(workspace.workspaceId, true);
  queryClient.setQueryData(activeKey, [record]);
  queryClient.setQueryData(archivedKey, []);
  const harness = createHookHarness(
    () => ({
      archive: useArchiveWorkspaceSession(workspace.workspaceId, sessionId),
      keepWorktree: useArchiveWorkspaceSessionKeepingWorktree(),
    }),
    undefined,
    {
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
  try {
    await harness.mount();
    let first: boolean | undefined;
    await harness.run(async () => {
      first = await harness.getLatest().archive.submit(
        {
          workspaceId: workspace.workspaceId,
          runnerId: TEST_RUNNER_ID,
          sessionId,
          confirmStop: true,
          removeWorktree: true,
          worktreeConfirmation: {
            workingDirectory: record.executionTarget.workingDirectory,
            branchName: "odt/chat",
          },
        },
        { workspaceLabel: "Workspace", targetLabel: "Chat" },
        [draft],
      );
    });
    expect(first).toBe(false);
    const failed = connection.backgroundOperations.getSnapshot()[0];
    if (!failed) throw new Error("Expected failed background attempt");
    expect(failed.archiveDraftFileIds).toEqual([draft.fileId, editedDraft.fileId]);

    let second: boolean | undefined;
    await harness.run(async () => {
      second = await harness.getLatest().keepWorktree(failed);
    });
    expect(second).toBe(true);
    expect(archiveInputs).toEqual([
      { workspaceId: workspace.workspaceId, sessionId, removeWorktree: true },
      { workspaceId: workspace.workspaceId, sessionId, removeWorktree: false },
    ]);
    const recovery = connection.backgroundOperations.getSnapshot()[1];
    expect(recovery?.phase).toBe("succeeded");
    expect(recovery?.archiveDraftFileIds).toEqual([draft.fileId, editedDraft.fileId]);
    expect(
      connection.backgroundOperations.getArchiveDraft(
        workspace.workspaceId,
        sessionId,
        draft.fileId,
      ),
    ).toEqual(draft);
    expect(
      connection.backgroundOperations.getArchiveDraft(
        workspace.workspaceId,
        sessionId,
        editedDraft.fileId,
      ),
    ).toEqual(editedDraft);
    expect(queryClient.getQueryData(activeKey)).toEqual([]);
    expect(queryClient.getQueryData(archivedKey)).toEqual([{ ...record, archivedAt: 3000 }]);
  } finally {
    await harness.unmount();
    connection.backgroundOperations.dispose();
    queryClient.clear();
  }
});
