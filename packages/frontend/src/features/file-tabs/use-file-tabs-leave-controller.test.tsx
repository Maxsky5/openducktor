import { describe, expect, mock, test } from "bun:test";
import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import { editFileTab, startFileTabSave } from "@/test-utils/file-tab-edits";
import { QueryProvider } from "@/test-utils/query-provider";
import { type FileTabRegistry, useFileTabRegistry } from "./file-tab-registry";
import { useFileTabsLeaveController } from "./use-file-tabs-leave-controller";

const OWNER = "owner";
const repoFile = { rootPath: "/repo", relativePath: "a.ts" };
const worktreeFile = { rootPath: "/repo/worktree", relativePath: "b.ts" };

const draftOf = (file: { rootPath: string; relativePath: string }): ArchiveFileDraft => ({
  fileId: taskExecutionSelectedFileKey(file),
  contents: "edited",
  baseline: {
    kind: "text",
    rootPath: file.rootPath,
    relativePath: file.relativePath,
    contents: "saved",
    revision: "1",
    size: 5,
    mtimeMs: 1,
  },
  branch: null,
});

const renderController = (onDiscardDrafts = mock((_drafts: readonly ArchiveFileDraft[]) => {})) => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryProvider>{children}</QueryProvider>
  );
  const view = renderHook(
    () => ({
      registry: useFileTabRegistry(),
      leave: useFileTabsLeaveController({ ownerKey: OWNER, repoPath: "/repo", onDiscardDrafts }),
    }),
    { wrapper },
  );
  return { view, onDiscardDrafts };
};

const edit = (registry: FileTabRegistry, file: { rootPath: string; relativePath: string }) =>
  act(() => {
    editFileTab(registry, OWNER, file);
  });

describe("useFileTabsLeaveController", () => {
  test("runs an action at once when no file has unsaved edits", () => {
    const { view } = renderController();
    const apply = mock(() => {});
    act(() => view.result.current.leave.requestContextTransition(apply));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(view.result.current.leave.dialog.open).toBe(false);
  });

  test("asks once for all unsaved files, and Discard drops their edits", () => {
    const { view, onDiscardDrafts } = renderController();
    edit(view.result.current.registry, repoFile);
    edit(view.result.current.registry, worktreeFile);
    const apply = mock(() => {});

    act(() => view.result.current.leave.requestContextTransition(apply));
    expect(view.result.current.leave.dialog).toMatchObject({ open: true, fileCount: 2 });
    expect(apply).not.toHaveBeenCalled();

    act(() => view.result.current.leave.dialog.onDiscard());
    expect(apply).toHaveBeenCalledTimes(1);
    expect(view.result.current.registry.states(OWNER).map((state) => state.draft)).toEqual([
      null,
      null,
    ]);
    expect(view.result.current.registry.discardCount(OWNER)).toBe(1);
    expect(onDiscardDrafts.mock.calls[0]?.[0]).toHaveLength(2);
  });

  test("Keep editing cancels the action and gives the file that the user edited last", () => {
    const { view } = renderController();
    edit(view.result.current.registry, repoFile);
    const cancel = mock(() => {});
    act(() => view.result.current.leave.requestContextTransition(() => {}, cancel));

    const kept: Array<ReturnType<typeof view.result.current.leave.dialog.onKeepEditing>> = [];
    act(() => {
      kept.push(view.result.current.leave.dialog.onKeepEditing());
    });
    expect(kept).toEqual([repoFile]);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(view.result.current.leave.dialog.open).toBe(false);
    expect(
      view.result.current.registry.read(OWNER, taskExecutionSelectedFileKey(repoFile))?.draft,
    ).not.toBeNull();
  });

  test("a repository branch switch counts only the files of the repository folder", () => {
    const { view } = renderController();
    edit(view.result.current.registry, worktreeFile);
    const apply = mock(() => {});
    act(() =>
      view.result.current.leave.requestContextTransition(apply, undefined, {
        kind: "root_branch_switch",
      }),
    );
    expect(apply).toHaveBeenCalledTimes(1);
  });

  test("an action waits for a running save, then asks when edits stay", () => {
    const { view } = renderController();
    const { registry } = view.result.current;
    act(() => startFileTabSave(registry, OWNER, repoFile));
    const apply = mock(() => {});
    act(() => view.result.current.leave.requestContextTransition(apply));
    expect(view.result.current.leave.dialog.open).toBe(false);
    expect(apply).not.toHaveBeenCalled();

    act(() =>
      registry.editor(OWNER, repoFile).store.dispatch({
        type: "save_succeeded",
        sessionId: taskExecutionSelectedFileKey(repoFile),
        baselineRevision: "1",
        result: { ...draftOf(repoFile).baseline, contents: "edited", revision: "2" },
        isDirty: false,
      }),
    );
    expect(apply).toHaveBeenCalledTimes(1);
  });

  test("an archive gets the drafts and the tabs keep their edits", () => {
    const { view } = renderController();
    edit(view.result.current.registry, repoFile);
    const apply = mock((_drafts?: readonly ArchiveFileDraft[]) => {});
    act(() =>
      view.result.current.leave.requestContextTransition(apply, undefined, {
        waitForSuccess: true,
        kind: "archive_chat",
      }),
    );
    act(() => view.result.current.leave.dialog.onDiscard());

    expect(apply.mock.calls[0]?.[0]).toEqual([draftOf(repoFile)]);
    expect(
      view.result.current.registry.read(OWNER, taskExecutionSelectedFileKey(repoFile))?.draft,
    ).toEqual(draftOf(repoFile));
  });

  test("a done archive drops the drafts that the user gave up and did not change after", async () => {
    const { view } = renderController();
    const { registry } = view.result.current;
    edit(registry, repoFile);
    edit(registry, worktreeFile);
    const archived = Promise.withResolvers<boolean>();
    act(() =>
      view.result.current.leave.requestContextTransition(() => archived.promise, undefined, {
        waitForSuccess: true,
        kind: "archive_chat",
      }),
    );
    act(() => view.result.current.leave.dialog.onDiscard());
    act(() => editFileTab(registry, OWNER, worktreeFile, "edited again"));

    await act(async () => archived.resolve(true));

    expect(registry.read(OWNER, taskExecutionSelectedFileKey(repoFile))?.draft).toBeNull();
    expect(registry.read(OWNER, taskExecutionSelectedFileKey(worktreeFile))?.draft?.contents).toBe(
      "edited again",
    );
  });

  test("a failed archive keeps the drafts in their tabs", async () => {
    const { view } = renderController();
    const { registry } = view.result.current;
    edit(registry, repoFile);
    act(() =>
      view.result.current.leave.requestContextTransition(async () => false, undefined, {
        waitForSuccess: true,
        kind: "archive_chat",
      }),
    );
    await act(async () => view.result.current.leave.dialog.onDiscard());

    expect(registry.read(OWNER, taskExecutionSelectedFileKey(repoFile))?.draft).toEqual(
      draftOf(repoFile),
    );
  });

  test("a discard after a switch gives the drafts to the cleanup of their owner", async () => {
    const first = mock((_drafts: readonly ArchiveFileDraft[]) => {});
    const second = mock((_drafts: readonly ArchiveFileDraft[]) => {});
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryProvider>{children}</QueryProvider>
    );
    const view = renderHook(
      ({ ownerKey, onDiscardDrafts }) => ({
        registry: useFileTabRegistry(),
        leave: useFileTabsLeaveController({ ownerKey, repoPath: "/repo", onDiscardDrafts }),
      }),
      { wrapper, initialProps: { ownerKey: OWNER, onDiscardDrafts: first } },
    );
    edit(view.result.current.registry, repoFile);
    // A workspace switch shows the next workspace before its selection ends.
    const apply = async () => {
      view.rerender({ ownerKey: "other", onDiscardDrafts: second });
      return true;
    };
    act(() =>
      view.result.current.leave.requestContextTransition(apply, undefined, {
        waitForSuccess: true,
      }),
    );

    await act(async () => view.result.current.leave.dialog.onDiscard());

    expect(first.mock.calls).toEqual([[[draftOf(repoFile)]]]);
    expect(second).not.toHaveBeenCalled();
  });

  test("a failed action keeps the edits", async () => {
    const { view } = renderController();
    edit(view.result.current.registry, repoFile);
    act(() =>
      view.result.current.leave.requestContextTransition(async () => false, undefined, {
        waitForSuccess: true,
      }),
    );
    await act(async () => view.result.current.leave.dialog.onDiscard());

    expect(
      view.result.current.registry.read(OWNER, taskExecutionSelectedFileKey(repoFile))?.draft,
    ).toEqual(draftOf(repoFile));
    expect(view.result.current.leave.dialog.open).toBe(false);
  });
});
