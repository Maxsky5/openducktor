import { describe, expect, mock, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { useTaskExecutionFilePreviewController } from "@/components/features/agents/file-preview/use-task-execution-file-preview-controller";
import { setLeavePolicy } from "@/test-utils/file-tab-edits";

const firstFile = { rootPath: "/repo", relativePath: "first.ts" };
const secondFile = { rootPath: "/repo", relativePath: "second.ts" };

describe("useTaskExecutionFilePreviewController", () => {
  test("keeps the selected file while a draft or a save blocks another selection", () => {
    const view = renderHook(() => useTaskExecutionFilePreviewController());
    act(() => view.result.current.onSelectFile(firstFile));
    act(() => setLeavePolicy(view.result.current.store, "confirm"));
    act(() => view.result.current.onSelectFile(secondFile));
    expect(view.result.current.model.selectedFile).toEqual(firstFile);

    act(() => view.result.current.model.leave.onKeepEditing());
    act(() => setLeavePolicy(view.result.current.store, "defer"));
    act(() => view.result.current.onSelectFile(secondFile));
    expect(view.result.current.model.selectedFile).toEqual(firstFile);
  });

  test("keeps the current context selected until a dirty preview transition is confirmed", () => {
    const view = renderHook(() => useTaskExecutionFilePreviewController());
    let selectedRoot = "/repo";
    const applyContextTransition = mock(() => {
      selectedRoot = "/other";
    });
    act(() => view.result.current.onSelectFile(firstFile));
    act(() => setLeavePolicy(view.result.current.store, "confirm"));

    act(() => view.result.current.requestContextTransition(applyContextTransition));

    expect(applyContextTransition).not.toHaveBeenCalled();
    expect(selectedRoot).toBe("/repo");
    expect(view.result.current.model.selectedFile).toEqual(firstFile);
    expect(view.result.current.model.leave.hasPendingDiscard).toBe(true);
    act(() => view.result.current.model.leave.onKeepEditing());
    expect(view.result.current.model.selectedFile).toEqual(firstFile);
    expect(view.result.current.model.leave.hasPendingDiscard).toBe(false);
    expect(applyContextTransition).not.toHaveBeenCalled();
    expect(selectedRoot).toBe("/repo");

    act(() => view.result.current.requestContextTransition(applyContextTransition));
    act(() => view.result.current.model.leave.onDiscard());

    expect(applyContextTransition).toHaveBeenCalledTimes(1);
    expect(selectedRoot).toBe("/other");
    expect(view.result.current.model.selectedFile).toBeNull();
  });

  test("defers a context transition during Save and applies it after Save settles cleanly", () => {
    const view = renderHook(() => useTaskExecutionFilePreviewController());
    const applyContextTransition = mock(() => {});
    act(() => view.result.current.onSelectFile(firstFile));
    act(() => setLeavePolicy(view.result.current.store, "defer"));

    act(() => view.result.current.requestContextTransition(applyContextTransition));

    expect(applyContextTransition).not.toHaveBeenCalled();
    expect(view.result.current.model.selectedFile).toEqual(firstFile);
    expect(view.result.current.model.leave.hasPendingDiscard).toBe(false);

    act(() => setLeavePolicy(view.result.current.store, "allow"));

    expect(applyContextTransition).toHaveBeenCalledTimes(1);
    expect(view.result.current.model.selectedFile).toBeNull();
  });

  test("asks before a deferred context transition when Save fails", () => {
    const view = renderHook(() => useTaskExecutionFilePreviewController());
    const applyContextTransition = mock(() => {});
    act(() => view.result.current.onSelectFile(firstFile));
    act(() => setLeavePolicy(view.result.current.store, "defer"));
    act(() => view.result.current.requestContextTransition(applyContextTransition));

    act(() => setLeavePolicy(view.result.current.store, "confirm"));

    expect(view.result.current.model.leave.hasPendingDiscard).toBe(true);
    expect(applyContextTransition).not.toHaveBeenCalled();
    act(() => view.result.current.model.leave.onKeepEditing());
    expect(applyContextTransition).not.toHaveBeenCalled();
    expect(view.result.current.model.selectedFile).toEqual(firstFile);
  });

  test("coalesces a newer context transition while confirmation is pending", () => {
    const view = renderHook(() => useTaskExecutionFilePreviewController());
    const firstApply = mock(() => {});
    const secondApply = mock(() => {});
    act(() => view.result.current.onSelectFile(firstFile));
    act(() => setLeavePolicy(view.result.current.store, "confirm"));

    act(() => view.result.current.requestContextTransition(firstApply));
    act(() => view.result.current.requestContextTransition(secondApply));
    act(() => view.result.current.model.leave.onDiscard());

    expect(firstApply).not.toHaveBeenCalled();
    expect(secondApply).toHaveBeenCalledTimes(1);
  });

  test("force-closes a dirty preview at a repository boundary", () => {
    const view = renderHook(() => useTaskExecutionFilePreviewController());
    const applyTransition = mock(() => {});
    act(() => view.result.current.onSelectFile(firstFile));
    act(() => setLeavePolicy(view.result.current.store, "confirm"));

    act(() => view.result.current.requestContextTransition(applyTransition, { force: true }));

    expect(applyTransition).toHaveBeenCalledTimes(1);
    expect(view.result.current.model.selectedFile).toBeNull();
    expect(view.result.current.model.leave.hasPendingDiscard).toBe(false);
  });

  test("defers a forced repository transition until Save settles", () => {
    const view = renderHook(() => useTaskExecutionFilePreviewController());
    const applyTransition = mock(() => {});
    act(() => view.result.current.onSelectFile(firstFile));
    act(() => setLeavePolicy(view.result.current.store, "defer"));

    act(() => view.result.current.requestContextTransition(applyTransition, { force: true }));

    expect(applyTransition).not.toHaveBeenCalled();
    expect(view.result.current.model.selectedFile).toEqual(firstFile);

    act(() => setLeavePolicy(view.result.current.store, "allow"));

    expect(applyTransition).toHaveBeenCalledTimes(1);
    expect(view.result.current.model.selectedFile).toBeNull();
  });

  test("applies a forced repository transition after Save fails", () => {
    const view = renderHook(() => useTaskExecutionFilePreviewController());
    const applyTransition = mock(() => {});
    act(() => view.result.current.onSelectFile(firstFile));
    act(() => setLeavePolicy(view.result.current.store, "defer"));

    act(() => view.result.current.requestContextTransition(applyTransition, { force: true }));
    act(() => setLeavePolicy(view.result.current.store, "confirm"));

    expect(applyTransition).toHaveBeenCalledTimes(1);
    expect(view.result.current.model.selectedFile).toBeNull();
    expect(view.result.current.model.leave.hasPendingDiscard).toBe(false);
  });
});
