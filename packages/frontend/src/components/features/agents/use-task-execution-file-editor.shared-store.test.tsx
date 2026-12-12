import { expect, test } from "bun:test";
import type { WorkspaceTextFileWriteResult } from "@openducktor/contracts";
import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createRef, type ReactNode } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { restoreAfterTestBody } from "@/test-utils/restore-after-test-body";
import { createFileEditorStore, type FileEditorStore } from "./file-preview/file-editor-state";
import { useTaskExecutionFileEditor } from "./use-task-execution-file-editor";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const workspaceSession = { workspaceId: "workspace", sessionId: "chat" };
const file = { rootPath: "/repo", relativePath: "notes.ts" };
const baseline = {
  ...file,
  kind: "text",
  contents: "saved",
  size: 5,
  mtimeMs: null,
  revision: "original",
} as const;

/** Renders an editor of the shared store, as one file tab view does. */
const renderEditor = (
  store: FileEditorStore,
  options: {
    connection?: ReturnType<typeof createTestClientConnection>;
    archiveDraftRef?: { current: ArchiveFileDraft | null };
  } = {},
) => {
  const connection = options.connection ?? createTestClientConnection();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryProvider connection={connection}>{children}</QueryProvider>
  );
  const { archiveDraftRef } = options;
  return renderHook(
    () =>
      useTaskExecutionFileEditor({
        runnerId: TEST_RUNNER_ID,
        selectedFile: file,
        readyResult: baseline,
        branch: null,
        requireBranch: false,
        scope: archiveDraftRef ? { kind: "chat", session: workspaceSession } : undefined,
        workspaceSession: archiveDraftRef ? workspaceSession : undefined,
        archiveDraftRef,
        store,
        onFileSaved: () => {},
      }),
    { wrapper },
  );
};

/** Runs a test body that renders editors. The next test starts after this body ends. */
const editorTest = (name: string, body: () => void | Promise<void>): void => {
  test(name, async () => {
    const endBody = restoreAfterTestBody(cleanup);
    try {
      await body();
    } finally {
      endBody();
    }
  });
};

const heldWrite = () => {
  const write = Promise.withResolvers<WorkspaceTextFileWriteResult>();
  const connection = createTestClientConnection({
    client: { filesystemWriteTextFile: () => write.promise },
  });
  return { write, connection };
};

editorTest("the background copy of a chat draft is the draft object of the store", () => {
  const store = createFileEditorStore();
  const archiveDraftRef = createRef<ArchiveFileDraft>();
  const view = renderEditor(store, { archiveDraftRef });

  act(() => view.result.current.onContentsChange("edited"));

  expect(store.draft()?.contents).toBe("edited");
  expect(store.draft() === archiveDraftRef.current).toBe(true);
});

editorTest("a view that mounts again shows the draft that the earlier view edited", () => {
  const store = createFileEditorStore();
  const first = renderEditor(store);
  act(() => first.result.current.onContentsChange("edited"));
  first.unmount();

  const second = renderEditor(store);

  expect(second.result.current.isDirty).toBe(true);
  expect(second.result.current.draftContents).toBe("edited");
  expect(second.result.current.session?.source.contents).toBe("edited");
});

editorTest("a save that ends after its view left clears the draft of the store", async () => {
  const store = createFileEditorStore();
  const { write, connection } = heldWrite();
  const view = renderEditor(store, { connection });
  act(() => view.result.current.onContentsChange("edited"));
  let saving: Promise<void> | undefined;
  act(() => {
    saving = view.result.current.save();
  });
  expect(store.get().isSaving).toBe(true);
  // The panel hides during the save.
  view.unmount();

  await act(async () => {
    write.resolve({ ...baseline, contents: "edited", revision: "saved" });
    await saving;
  });

  expect(store.get().isSaving).toBe(false);
  expect(store.get().isDirty).toBe(false);
  expect(store.draft()).toBeNull();
});

editorTest("a save that ends after a move keeps the edits of the new view", async () => {
  const store = createFileEditorStore();
  const { write, connection } = heldWrite();
  const first = renderEditor(store, { connection });
  act(() => first.result.current.onContentsChange("edited"));
  let saving: Promise<void> | undefined;
  act(() => {
    saving = first.result.current.save();
  });
  first.unmount();
  const second = renderEditor(store, { connection });
  act(() => second.result.current.onContentsChange("edited twice"));

  await act(async () => {
    write.resolve({ ...baseline, contents: "edited", revision: "saved" });
    await saving;
  });

  expect(store.get().isDirty).toBe(true);
  expect(store.draft()?.contents).toBe("edited twice");
  expect(store.draft()?.baseline.revision).toBe("saved");
});
