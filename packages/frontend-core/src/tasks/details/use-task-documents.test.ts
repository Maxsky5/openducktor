import "../../test-support/dom-environment";
import type { WorkspaceRef } from "@openducktor/contracts";
import { workspaceRefFixture } from "../../test-support/workspace-ref-fixture";
import { createTaskCardFixture } from "../../test-support/shared-test-fixtures";
import { describe, expect, mock, test } from "bun:test";
import { useQueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";
import type { ClientConnection } from "../../connection/client-connection";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { documentQueryKeys, type TaskDocumentReader } from "../../queries/documents";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "../../test-support/testing-library-fake-timers";
import type { TaskDocumentPayload } from "../../types/task-documents";
import { type TaskDocumentState, useTaskDocuments } from "./use-task-documents";

setupTestingLibraryFakeTimers();

const REPO = "/use-task-documents-test/repo";
const TASK_ID = "task-1";
const document = (markdown: string, updatedAt = "2026-05-07T20:00:00.000Z") => ({
  markdown,
  updatedAt,
});

const renderDocuments = (connection: ClientConnection) =>
  renderHook(
    ({ taskId, repo }) => ({
      documents: useTaskDocuments(createTaskCardFixture({ id: taskId }), workspaceRefFixture(repo)),
      queryClient: useQueryClient(),
    }),
    {
      initialProps: { taskId: TASK_ID, repo: REPO },
      wrapper: ({ children }: PropsWithChildren) =>
        createElement(ClientConnectionProvider, { connection }, children),
    },
  );
type DocumentView = ReturnType<typeof renderDocuments>;

const withDocuments = async (
  read: TaskDocumentReader,
  run: (view: DocumentView) => Promise<void>,
) => {
  // The hook has no reader override. The test host supplies the reads.
  const connection = createTestClientConnection({ client: { workflowArtifactGet: read } });
  let view: DocumentView | undefined;
  try {
    view = renderDocuments(connection);
    await run(view);
  } finally {
    view?.unmount();
    view?.result.current.queryClient.clear();
  }
};

const waitForDocuments = (
  view: DocumentView,
  expected: Partial<Record<"spec" | "plan" | "qaReport", Partial<TaskDocumentState>>>,
) =>
  waitFor(() => expect(view.result.current.documents.documents).toMatchObject(expected), {
    timeout: 500,
  });

const cachedSpec = (view: DocumentView, repo = REPO, taskId = TASK_ID) =>
  view.result.current.queryClient.getQueryData<TaskDocumentPayload>(
    documentQueryKeys.document(workspaceRefFixture(repo), taskId, "spec"),
  );

describe("useTaskDocuments", () => {
  test("reload starts a fresh read while the initial read is in flight", async () => {
    const initialRead = Promise.withResolvers<TaskDocumentPayload>();
    const reloadRead = Promise.withResolvers<TaskDocumentPayload>();
    let specReads = 0;
    const read: TaskDocumentReader = async (_repo, _taskId, section) => {
      if (section !== "spec") {
        return document(`${section} content`);
      }
      specReads += 1;
      return specReads === 1 ? initialRead.promise : reloadRead.promise;
    };
    const fresh = document("# Reloaded spec", "2026-05-07T20:05:00.000Z");
    await withDocuments(read, async (view) => {
      expect(specReads).toBe(1);
      expect(view.result.current.documents.documents.spec!.isLoading).toBe(true);
      act(() => view.result.current.documents.reloadDocument("spec"));
      await waitFor(() => expect(specReads).toBe(2), { timeout: 500 });
      await act(async () => {
        reloadRead.resolve(fresh);
        await reloadRead.promise;
      });
      await waitForDocuments(view, { spec: fresh });
      // Even a later timestamp from the canceled read must not undo the requested reload.
      await act(async () => {
        initialRead.resolve(document("# Canceled read", "2026-05-07T20:10:00.000Z"));
        await initialRead.promise;
      });
      expect(view.result.current.documents.documents.spec!.markdown).toBe(fresh.markdown);
      expect(cachedSpec(view)).toEqual(fresh);
      expect(view.result.current.documents.documents.plan!.markdown).toBe("plan content");
      expect(view.result.current.documents.documents.qaReport!.markdown).toBe("qaReport content");
    });
  });

  test.each([
    { name: "task", repo: REPO, taskId: "task-2" },
    { name: "workspace", repo: "/use-task-documents-test/other-repo", taskId: TASK_ID },
  ])("a $name change keeps late reads and reloads in their own query keys", async (next) => {
    const oldRead = Promise.withResolvers<TaskDocumentPayload>();
    const nextRead = Promise.withResolvers<TaskDocumentPayload>();
    let reloading = false;
    const oldDocument = document("# Old scope spec");
    const nextDocument = document("# Next scope spec");
    const fresh = document("# Reloaded next spec", "2026-05-07T20:05:00.000Z");
    const read = mock(
      async ({ workspaceId: repo }: WorkspaceRef, taskId: string, section: string) => {
        const oldScope = repo === REPO && taskId === TASK_ID;
        if (section !== "spec") {
          return document(`${section} ${oldScope ? "old" : "next"}`);
        }
        if (oldScope) {
          return oldRead.promise;
        }
        return reloading ? fresh : nextRead.promise;
      },
    );
    await withDocuments(read, async (view) => {
      await waitForDocuments(view, { plan: { markdown: "plan old" } });
      view.rerender({ repo: next.repo, taskId: next.taskId });
      expect(view.result.current.documents.documents.spec!.markdown).toBe("");
      expect(view.result.current.documents.documents.spec!.isLoading).toBe(true);
      await act(async () => {
        nextRead.resolve(nextDocument);
        await nextRead.promise;
      });
      await waitForDocuments(view, {
        spec: nextDocument,
        plan: { markdown: "plan next" },
        qaReport: { markdown: "qaReport next" },
      });
      await act(async () => {
        oldRead.resolve(oldDocument);
        await oldRead.promise;
      });
      expect(cachedSpec(view)).toEqual(oldDocument);
      expect(view.result.current.documents.documents.spec!.markdown).toBe(nextDocument.markdown);
      reloading = true;
      act(() => view.result.current.documents.reloadDocument("spec"));
      await waitForDocuments(view, { spec: fresh });
      expect(read).toHaveBeenLastCalledWith(workspaceRefFixture(next.repo), next.taskId, "spec");
      expect(cachedSpec(view)).toEqual(oldDocument);
      expect(cachedSpec(view, next.repo, next.taskId)).toEqual(fresh);
    });
  });

  test("a failed refresh shows an error, preserves cached content, and can recover", async () => {
    const failedRead = Promise.withResolvers<TaskDocumentPayload>();
    let failRefresh = false;
    const cached = document("# Cached spec");
    const failure = "Task store is unavailable. Reopen the workspace and reload the document.";
    await withDocuments(
      async (_repo, _taskId, section) =>
        failRefresh && section === "spec" ? failedRead.promise : cached,
      async (view) => {
        await waitForDocuments(view, { spec: cached });
        failRefresh = true;
        act(() => view.result.current.documents.reloadDocument("spec"));
        await act(async () => failedRead.reject(new Error(failure)));
        await waitForDocuments(view, { spec: { error: failure } });
        expect(view.result.current.documents.documents.spec!).toEqual({
          ...cached,
          loaded: true,
          isLoading: false,
          error: failure,
        });
        expect(cachedSpec(view)).toEqual(cached);
        failRefresh = false;
        act(() => view.result.current.documents.reloadDocument("spec"));
        await waitForDocuments(view, { spec: { ...cached, error: null } });
      },
    );
  });
});
