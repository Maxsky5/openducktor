import { enableIframeLoading } from "@/test-utils/enable-iframe-loading";
import { ShellPlatformContext } from "@/lib/shell-platform";
import { createUnavailableShellBridge } from "@/lib/shell-bridge";
import { ChatFileLinkProvider } from "./agent-chat/agent-chat-file-link-provider";
import type { ChatFileLinkOwner } from "./agent-chat/agent-chat-file-link-context";
import { AgentChatMarkdownRenderer } from "./agent-chat/agent-chat-markdown-renderer";
import { describe, expect, mock, onTestFinished, spyOn, test } from "bun:test";
import type {
  WorkspaceTextFileReadResult,
  WorkspaceTextFileWriteResult,
} from "@openducktor/contracts";
import { HostInvokeError, type HostClient } from "@openducktor/host-client";
import { File, type CodeViewFileItem, type RenderFileResult } from "@pierre/diffs";
import type { Editor, EditorType } from "@pierre/diffs/edit";
import { notifyManager, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  createElement,
  type PropsWithChildren,
  type ReactElement,
  useEffect,
  useState,
} from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { filesystemQueryKeys } from "@openducktor/frontend-core/queries/filesystem";
import { restoreAfterTestBody } from "@/test-utils/restore-after-test-body";
import { withAnimationFrameTestDriver } from "@openducktor/frontend-core/test-support/animation-frame-test-driver";
import {
  type TaskExecutionSelectedFile,
  taskExecutionSelectedFileKey,
} from "./task-execution-file-explorer-model";
import { TaskExecutionSelectedFilePreview } from "./task-execution-file-preview";
import {
  createFileEditorStore,
  type FileEditorStore,
  leavePolicyOf,
  type TaskExecutionFilePreviewLeavePolicy,
} from "./file-preview/file-editor-state";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

// Load the real editor before timed test bodies start.
await Promise.all([
  import("../task-description-editor/task-description-editor"),
  import("../task-description-editor/task-description-markdown"),
  import("../task-description-editor/task-description-visual-editor"),
]);

let readTextFileMock: ReturnType<typeof mock>;
let writeTextFileMock: ReturnType<typeof mock>;
let codeViewMountCount = 0;
let codeViewUnmountCount = 0;
const actualPreviewPierre = await import("./task-execution-file-preview-pierre");
type PreviewWorkerPool = Pick<
  NonNullable<ReturnType<typeof actualPreviewPierre.useWorkerPool>>,
  "getFileResultCache" | "primeFileHighlightCache" | "subscribeToStatChanges"
>;
type PreviewCodeViewProps = Parameters<typeof actualPreviewPierre.CodeView>[0];
type PreviewEditorOptions = NonNullable<PreviewCodeViewProps["editorOptions"]>;
type PreviewEditor = Editor<EditorType, undefined, undefined>;
type PreviewEditorFactory = Parameters<typeof actualPreviewPierre.EditProvider>[0]["createEditor"];

let latestCodeViewProps: PreviewCodeViewProps | null = null;
const editProviderFactories: PreviewEditorFactory[] = [];

const firstCodeViewItem = (): CodeViewFileItem => {
  const item = latestCodeViewProps?.items[0];
  if (!item) {
    throw new Error("Expected the file preview to render one CodeView item.");
  }
  return item;
};

const createAttachedEditor = (
  options: PreviewEditorOptions | undefined,
  editorType: EditorType = "file",
): PreviewEditor => {
  const createEditor = editProviderFactories.at(-1);
  if (!options || !createEditor) {
    throw new Error("Expected an editor factory and options.");
  }

  return createEditor<EditorType>(editorType, options);
};

const attachEditor = (options: PreviewEditorOptions | undefined, editor: PreviewEditor): void => {
  if (!options) {
    throw new Error("Expected editor options.");
  }

  options.onAttach?.(editor, new File<undefined>());
};
let secondFileReadMode: "pending" | "resolve" = "pending";
let previewTheme: "light" | "dark" = "light";
let latestQueryClient: QueryClient | null = null;
// Host commands for the connection of the next rendered preview.
let hostClient: Partial<HostClient> = {};
let workerPoolMock: PreviewWorkerPool | undefined;

const runAsyncUiAction = async (action: () => void): Promise<void> => {
  await act(async () => {
    action();
    await new Promise((resolve) => globalThis.setTimeout(resolve, 0));
    await Promise.resolve();
  });
};

/** Types new file contents in the code editor. */
const editFile = (contents: string): void => {
  const item = firstCodeViewItem();
  act(() => latestCodeViewProps?.onItemEditChange?.(item, { ...item.file, contents }));
};

/** Reads the open file again from the host and waits for the result. */
const refreshFiles = async (): Promise<void> => {
  await act(async () => {
    await latestQueryClient?.invalidateQueries();
  });
};

const reviewLatestVersion = (): Promise<void> =>
  runAsyncUiAction(() =>
    fireEvent.click(screen.getByRole("button", { name: "Review latest version" })),
  );

const waitForDirtyFile = async (): Promise<void> => {
  await screen.findByRole("status", { name: "Unsaved changes" });
};

const waitForCleanFile = async (): Promise<void> => {
  await waitFor(() =>
    expect(screen.queryAllByRole("status", { name: "Unsaved changes" }).length).toBe(0),
  );
};

/** Opens the header menu of the file view, which holds `Save file`, when it is closed. */
const openFileHeaderMenu = () => {
  if (!screen.queryByRole("menu")) {
    const trigger = screen.getByRole("button", { name: "More file actions" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  }
  return within(screen.getByRole("menu"));
};

/**
 * Reads the save item of the header menu, or null when the view cannot save. The menu closes
 * again, because an open menu hides the rest of the page from queries.
 */
const readSaveAction = (name: "Save file" | "Saving file" = "Save file") => {
  const item = openFileHeaderMenu().queryByRole("menuitem", { name: new RegExp(`^${name}`) });
  const state = item
    ? {
        disabled: item.hasAttribute("data-disabled"),
        busy: item.getAttribute("aria-busy") === "true",
      }
    : null;
  // The trigger toggles the menu closed. An Escape close leaves happy-dom unable to open it again.
  fireEvent.pointerDown(screen.getByRole("button", { name: "More file actions", hidden: true }), {
    button: 0,
    ctrlKey: false,
  });
  return state;
};

/**
 * Opens the header menu and returns the click of its `Save file` item. Open the menu outside act:
 * act holds the open state until it ends, so the menu would not render inside it.
 */
const saveActionClick = (): (() => void) => {
  const item = openFileHeaderMenu().getByRole("menuitem", { name: /^Save file/ });
  return () => fireEvent.click(item);
};

const dispatchPreviewSaveShortcut = async (modifier: "ctrlKey" | "metaKey" = "ctrlKey") => {
  const event = new KeyboardEvent("keydown", {
    key: "s",
    code: "KeyS",
    [modifier]: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => screen.getByLabelText("Selected file preview").dispatchEvent(event));
  return event;
};

const actualThemeProvider = await import("@/components/layout/theme-provider");
let moduleSpies: Array<{ mockRestore: () => void }> = [];

const firstFile: TaskExecutionSelectedFile = {
  rootPath: "/repo",
  relativePath: "src/first.ts",
};
const secondFile: TaskExecutionSelectedFile = {
  rootPath: "/repo",
  relativePath: "src/second.ts",
};
const editorConfigFile: TaskExecutionSelectedFile = {
  rootPath: "/repo",
  relativePath: ".editorconfig",
};

const textFileResult = (
  selectedFile: TaskExecutionSelectedFile,
  contents: string,
): WorkspaceTextFileReadResult => ({
  kind: "text",
  rootPath: selectedFile.rootPath,
  relativePath: selectedFile.relativePath,
  contents,
  size: contents.length,
  mtimeMs: 1_760_000_000_000,
  revision: `revision:${contents}`,
});

const textFileWriteResult = (
  selectedFile: TaskExecutionSelectedFile,
  contents: string,
  revision: string,
): WorkspaceTextFileWriteResult => ({
  kind: "text",
  rootPath: selectedFile.rootPath,
  relativePath: selectedFile.relativePath,
  contents,
  size: contents.length,
  mtimeMs: 1_760_000_000_001,
  revision,
});

const imageFileResult = (
  selectedFile: TaskExecutionSelectedFile,
  overrides: Partial<Extract<WorkspaceTextFileReadResult, { kind: "image" }>> = {},
): Extract<WorkspaceTextFileReadResult, { kind: "image" }> => ({
  kind: "image",
  rootPath: selectedFile.rootPath,
  relativePath: selectedFile.relativePath,
  mime: "image/png",
  base64: "aW1hZ2U=",
  size: 5,
  mtimeMs: 1,
  revision: "image-1",
  ...overrides,
});

const unsupportedFileResult = (
  selectedFile: TaskExecutionSelectedFile,
): WorkspaceTextFileReadResult => ({
  kind: "unsupported",
  rootPath: selectedFile.rootPath,
  relativePath: selectedFile.relativePath,
  reason: "binary",
  message: "Binary files cannot be previewed as text.",
  size: 3,
  mtimeMs: 1,
});

const staleRevisionError = (selectedFile: TaskExecutionSelectedFile): HostInvokeError =>
  new HostInvokeError("The file changed after it was loaded.", {
    kind: "workspace_text_file_write",
    workspaceTextFileWriteFailure: {
      code: "stale_revision",
      message: "The file changed after it was loaded.",
      rootPath: selectedFile.rootPath,
      relativePath: selectedFile.relativePath,
    },
  });

function CaptureQueryClient(): null {
  latestQueryClient = useQueryClient();
  return null;
}

function PreviewTestProviders({ children }: PropsWithChildren): ReactElement {
  const [connection] = useState<ClientConnection>(() =>
    createTestClientConnection({ client: hostClient }),
  );
  return (
    <QueryProvider connection={connection}>
      <CaptureQueryClient />
      {children}
    </QueryProvider>
  );
}

type PreviewInput = {
  selectedFile: TaskExecutionSelectedFile;
  focus?: { request: number; onDone: () => void };
};

/** The editor state of each file, as the file tab registry keeps it. A test starts with none. */
const previewStores = new Map<string, FileEditorStore>();
const previewStore = (file: TaskExecutionSelectedFile): FileEditorStore => {
  const key = taskExecutionSelectedFileKey(file);
  const store = previewStores.get(key) ?? createFileEditorStore();
  previewStores.set(key, store);
  return store;
};

const NO_FOCUS_REQUEST = { request: 0, onDone: () => {} };

/** The leave policies of a store, from now on, each change once. */
const recordLeavePolicies = (store: FileEditorStore): TaskExecutionFilePreviewLeavePolicy[] => {
  const policies = [leavePolicyOf(store.get())];
  store.subscribe(() => {
    const next = leavePolicyOf(store.get());
    if (next !== policies.at(-1)) policies.push(next);
  });
  return policies;
};

const renderPreview = (
  model: PreviewInput,
  theme: "light" | "dark" = "light",
  onFileSaved: () => void = () => {},
  branch: string | null = null,
  requireBranch = false,
  workspaceSession?: { workspaceId: string; sessionId: string },
  store?: FileEditorStore,
) => {
  previewTheme = theme;

  return (
    <PreviewTestProviders>
      <TaskExecutionSelectedFilePreview
        runnerId={TEST_RUNNER_ID}
        selectedFile={model.selectedFile}
        focus={model.focus ?? NO_FOCUS_REQUEST}
        onFileSaved={onFileSaved}
        branch={branch}
        requireBranch={requireBranch}
        workspaceSession={workspaceSession}
        store={store ?? previewStore(model.selectedFile)}
      />
    </PreviewTestProviders>
  );
};

const installPreviewFakes = (): void => {
  previewStores.clear();
  codeViewMountCount = 0;
  codeViewUnmountCount = 0;
  latestCodeViewProps = null;
  editProviderFactories.length = 0;
  secondFileReadMode = "pending";
  previewTheme = "light";
  latestQueryClient = null;
  workerPoolMock = undefined;

  readTextFileMock = mock<HostClient["filesystemReadTextFile"]>((input) => {
    if (input.relativePath === secondFile.relativePath) {
      if (secondFileReadMode === "resolve") {
        return Promise.resolve(textFileResult(secondFile, "const second = true;"));
      }
      return new Promise<WorkspaceTextFileReadResult>(() => {});
    }
    if (input.relativePath === editorConfigFile.relativePath) {
      return Promise.resolve(textFileResult(editorConfigFile, "root = true"));
    }
    return Promise.resolve(textFileResult(firstFile, "const first = true;"));
  });
  writeTextFileMock = mock<HostClient["filesystemWriteTextFile"]>(async (input) => ({
    kind: "text" as const,
    rootPath: input.rootPath,
    relativePath: input.relativePath,
    contents: input.contents,
    size: input.contents.length,
    mtimeMs: 1_760_000_000_001,
    revision: `${input.revision}:saved`,
  }));

  hostClient = {
    filesystemResolvePath: async (_runnerId, path) => path,
    gitCanonicalizePath: async (_runnerId, path) => path,
    filesystemReadTextFile: readTextFileMock,
    filesystemWriteTextFile: writeTextFileMock,
  };

  moduleSpies = [
    spyOn(actualThemeProvider, "useTheme").mockImplementation(() => ({
      theme: previewTheme,
      appearance: previewTheme,
      themePreference: previewTheme,
      setThemePreference: () => {},
    })),
    spyOn(actualPreviewPierre, "useWorkerPool").mockImplementation(() => {
      // SAFETY: The preview reads only the three worker-pool methods in PreviewWorkerPool.
      return workerPoolMock as ReturnType<typeof actualPreviewPierre.useWorkerPool>;
    }),
    spyOn(actualPreviewPierre, "EditProvider").mockImplementation(({ children, createEditor }) => {
      editProviderFactories.push(createEditor);
      return <>{children}</>;
    }),
    spyOn(actualPreviewPierre, "CodeView").mockImplementation((props): ReactElement => {
      latestCodeViewProps = props;
      useEffect(() => {
        codeViewMountCount += 1;
        return () => {
          codeViewUnmountCount += 1;
        };
      }, []);
      return createElement(
        "pre",
        {
          "aria-label": "Code editor",
          "data-testid": "mock-code-view",
          style: props.style,
          tabIndex: -1,
        },
        props.items[0]?.file.contents ?? "",
      );
    }),
  ];
};

const removePreviewFakes = (): void => {
  cleanup();
  document.documentElement.classList.remove("dark", "light");
  for (const moduleSpy of moduleSpies) {
    moduleSpy.mockRestore();
  }
  moduleSpies = [];
  hostClient = {};
};

/** Runs a test body with the preview fakes. The next test starts after this body ends. */
const previewTest = (name: string, body: () => Promise<void>, timeout?: number): void => {
  test(
    name,
    async () => {
      const endBody = restoreAfterTestBody(removePreviewFakes);
      try {
        installPreviewFakes();
        await body();
      } finally {
        endBody();
      }
    },
    timeout,
  );
};

function WindowsTranscriptPreview({
  scope,
  href,
}: {
  scope: "task" | "workspace";
  href: string;
}): ReactElement {
  const [file, setFile] = useState<TaskExecutionSelectedFile | null>(null);
  const common = {
    workspaceId: "workspace-1",
    runnerId: TEST_RUNNER_ID,
    repoPath: "C:/repo",
    workingDirectory: "C:/repo/task",
    ownerKey: "main",
    onSelectFile: setFile,
  };
  const workspaceSession = { workspaceId: common.workspaceId, sessionId: "chat" };
  const owner: ChatFileLinkOwner =
    scope === "workspace"
      ? { ...common, kind: "workspace", workspaceSession }
      : { ...common, taskId: "a" };
  return (
    <>
      <ChatFileLinkProvider owner={owner}>
        <AgentChatMarkdownRenderer markdown={`[linked file](${href})`} />
      </ChatFileLinkProvider>
      {file && (
        <TaskExecutionSelectedFilePreview
          runnerId={TEST_RUNNER_ID}
          workspaceSession={owner.workspaceSession}
          selectedFile={file}
          focus={NO_FOCUS_REQUEST}
          store={previewStore(file)}
          onFileSaved={() => {}}
        />
      )}
    </>
  );
}

/** The host request for a file that the user opened by path. */
const localRequest = ({ rootPath, relativePath }: TaskExecutionSelectedFile) => ({
  runnerId: TEST_RUNNER_ID,
  rootPath,
  relativePath,
  scope: { kind: "local" },
});

describe("TaskExecutionSelectedFilePreview", () => {
  for (const { scope, href, rootPath } of [
    { scope: "task", href: "file:///D:/reports/a.ts", rootPath: String.raw`D:\reports` },
    { scope: "workspace", href: "file:///D:/a.ts", rootPath: "D:\\" },
  ] as const) {
    previewTest(`opens and saves a canonical Windows outside file: ${scope}, ${href}`, async () => {
      const selectedFile: TaskExecutionSelectedFile = {
        rootPath,
        relativePath: "a.ts",
        access: "local",
      };
      hostClient.gitCanonicalizePath = async (_runnerId, path) => path.replaceAll("/", "\\");
      hostClient.filesystemResolvePath = async () => String.raw`C:\repo\task`;
      readTextFileMock.mockResolvedValue(textFileResult(selectedFile, "before"));
      const view = render(
        <PreviewTestProviders>
          <WindowsTranscriptPreview scope={scope} href={href} />
        </PreviewTestProviders>,
      );
      try {
        fireEvent.click(screen.getByRole("link", { name: "linked file" }));
        await screen.findByText("before");
        expect(readTextFileMock).toHaveBeenCalledWith(localRequest(selectedFile));
        editFile("after");
        await waitForDirtyFile();
        await dispatchPreviewSaveShortcut();
        await waitForCleanFile();
        expect(writeTextFileMock).toHaveBeenCalledWith({
          ...localRequest(selectedFile),
          contents: "after",
          revision: "revision:before",
        });
        expect(
          latestQueryClient?.getQueryData(
            filesystemQueryKeys.textFile(TEST_RUNNER_ID, rootPath, "a.ts", { kind: "local" }),
          ),
        ).toMatchObject({ rootPath, contents: "after" });
        expect(
          latestQueryClient?.getQueryCache().findAll({
            queryKey: filesystemQueryKeys.textFileRoot(
              TEST_RUNNER_ID,
              rootPath.replaceAll("\\", "/"),
            ),
          }),
        ).toHaveLength(0);
      } finally {
        view.unmount();
      }
    });
  }

  for (const [phase, scope, rootPath, relativePath] of [
    ["during", "workspace", "D:/reports", "story.jpg"],
    ["after", "workspace", "D:/reports", "story.jpg"],
    ["after", "workspace", "C:/repo/task", "out/story.jpg"],
    ["after", "task", "C:/repo/task", "out/story.jpg"],
  ] as const) {
    previewTest(
      `clicking the same ${scope} link ${phase} the initial read reloads ${relativePath}`,
      async () => {
        hostClient = {
          gitCanonicalizePath: async (_runnerId, path) => path,
          filesystemResolvePath: async () => "C:/repo/task",
          filesystemReadTextFile: readTextFileMock,
        };
        const first: WorkspaceTextFileReadResult = {
          kind: "image",
          rootPath,
          relativePath,
          mime: "image/jpeg",
          base64: "b2xk",
          revision: "first",
          width: 1080,
          height: 1920,
          size: 3,
          mtimeMs: 1,
        };
        const pending = Promise.withResolvers<WorkspaceTextFileReadResult>();
        readTextFileMock.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
          ...first,
          revision: "second",
          base64: "bmV3",
          width: 1280,
          height: 720,
        });
        const view = render(
          <PreviewTestProviders>
            <WindowsTranscriptPreview scope={scope} href={`file:///${rootPath}/${relativePath}`} />
          </PreviewTestProviders>,
        );
        try {
          const link = screen.getByRole("link", { name: "linked file" });
          await act(async () => fireEvent.click(link));
          expect(readTextFileMock).toHaveBeenCalledTimes(1);
          if (phase === "after") {
            pending.resolve(first);
            await screen.findByText(/1080 × 1920/);
          }
          await act(async () => fireEvent.click(link));
          if (phase === "during") await act(async () => pending.resolve(first));
          expect(readTextFileMock).toHaveBeenCalledTimes(2);
          await screen.findByText(/1280 × 720/);
        } finally {
          pending.resolve(first);
          view.unmount();
        }
      },
    );
  }

  previewTest(
    "bounds image reads and shows the cached external image while checking its revision on return",
    async () => {
      const files = ["one.png", "two.JPG", "three.webp", "four.svg"].map((relativePath) => ({
        rootPath: "/tmp",
        relativePath,
        access: "local" as const,
      }));
      const reads = files.map(() => Promise.withResolvers<WorkspaceTextFileReadResult>());
      const result = (index: number) =>
        imageFileResult(files[index]!, { revision: `image-${index}` });
      readTextFileMock.mockImplementation((input: { relativePath: string }) => {
        const index = files.findIndex((file) => file.relativePath === input.relativePath);
        return reads[index]!.promise;
      });
      const content = (index: number) => renderPreview({ selectedFile: files[index]! });
      const view = await act(async () => render(content(0)));
      const client = latestQueryClient!;
      try {
        expect(readTextFileMock).toHaveBeenCalledTimes(1);
        await act(async () => view.rerender(content(1)));
        expect(readTextFileMock).toHaveBeenCalledTimes(2);
        for (const index of [2, 3]) {
          await act(async () => view.rerender(content(index)));
          expect(
            client.isFetching({
              queryKey: filesystemQueryKeys.textFile(
                TEST_RUNNER_ID,
                "/tmp",
                files[index]!.relativePath,
                {
                  kind: "local",
                },
              ),
            }),
          ).toBe(1);
        }
        expect(readTextFileMock).toHaveBeenCalledTimes(2);
        await act(async () => reads[0]!.resolve(result(0)));
        expect(readTextFileMock).toHaveBeenCalledTimes(3);
        expect(readTextFileMock.mock.calls.at(-1)?.[0]).toEqual(localRequest(files[3]!));
        await act(async () => {
          reads[1]!.resolve(result(1));
          reads[3]!.resolve(result(3));
        });
        await screen.findByRole("img", { name: "four.svg" });
        // The file can change outside the working directory while the preview is closed.
        await act(async () => view.rerender(<PreviewTestProviders>{null}</PreviewTestProviders>));
        const replacement = Promise.withResolvers<WorkspaceTextFileReadResult>();
        readTextFileMock.mockReturnValueOnce(replacement.promise);
        await act(async () => view.rerender(content(3)));
        expect(screen.getByRole("img", { name: "four.svg" })).toBeTruthy();
        await act(async () =>
          replacement.resolve({
            ...result(3),
            base64: "bmV3",
            revision: "replaced",
            width: 1280,
            height: 720,
            size: 3,
          }),
        );
        expect(readTextFileMock).toHaveBeenCalledTimes(4);
        await screen.findByText(/1280 × 720/);
      } finally {
        view.unmount();
        await act(async () => {
          reads.forEach((read, index) => read.resolve(result(index)));
          await Promise.all(reads.map((read) => read.promise));
        });
        client.clear();
      }
    },
  );

  // This flow loads the real rich editor and its Markdown extensions.
  previewTest(
    "loads relative Markdown images from the file directory and keeps source paths",
    async () => {
      const selectedFile: TaskExecutionSelectedFile = {
        rootPath: "/tmp",
        relativePath: "docs/report.md",
        access: "local",
      };
      const markdown = "![Diagram](../assets/diagram.png)\n\n![Web](https://example.com/image.png)";
      const resolvePath = mock<HostClient["filesystemResolvePath"]>(async (_runnerId, path) => {
        expect(path).toBe("/tmp/docs/../assets/diagram.png");
        return "/tmp/assets/diagram.png";
      });
      const reportRequested = Promise.withResolvers<void>();
      const report = Promise.withResolvers<WorkspaceTextFileReadResult>();
      readTextFileMock.mockImplementation(async (input) => {
        if (input.relativePath === "docs/report.md") {
          reportRequested.resolve();
          return report.promise;
        }
        return imageFileResult({ rootPath: "/tmp/assets", relativePath: "diagram.png" });
      });
      hostClient.filesystemResolvePath = resolvePath;
      render(renderPreview({ selectedFile }));
      await reportRequested.promise;
      await runAsyncUiAction(() => report.resolve(textFileResult(selectedFile, markdown)));
      const image = await screen.findByRole("img", { name: "Diagram" }, { timeout: 4_000 });
      await waitFor(() => expect(image.getAttribute("src")).toMatch(/^blob:/));
      expect(readTextFileMock).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        rootPath: "/tmp/assets",
        relativePath: "diagram.png",
        scope: { kind: "local" },
      });
      expect(screen.getByRole("img", { name: "Web" }).getAttribute("src")).toBe(
        "https://example.com/image.png",
      );
      expect(resolvePath).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "Markdown" }));
      expect(screen.getByRole("textbox", { name: "Markdown source" })).toHaveProperty(
        "value",
        markdown,
      );
    },
    5000,
  );

  // This flow loads the real Markdown view for the read-only preview.
  previewTest(
    "loads relative images in the preview of a Markdown file that Visual mode cannot edit",
    async () => {
      const selectedFile: TaskExecutionSelectedFile = {
        rootPath: "/tmp",
        relativePath: "docs/report.md",
        access: "local",
      };
      const markdown = "![Diagram](../assets/diagram.png)\n\nPress <kbd>Enter</kbd>.";
      readTextFileMock.mockImplementation(async (input) =>
        input.relativePath === "docs/report.md"
          ? textFileResult(selectedFile, markdown)
          : imageFileResult({ rootPath: "/tmp/assets", relativePath: "diagram.png" }),
      );
      hostClient.filesystemResolvePath = async () => "/tmp/assets/diagram.png";
      render(renderPreview({ selectedFile }));

      const preview = await screen.findByRole(
        "region",
        { name: "Description preview" },
        { timeout: 4_000 },
      );
      expect(screen.getByRole("alert").textContent).toContain("Raw HTML");
      await waitFor(() =>
        expect(preview.querySelector('img[alt="Diagram"]')?.getAttribute("src")).toMatch(/^blob:/),
      );
    },
    5000,
  );

  previewTest(
    "opens HTML as source and keeps the unsaved draft and editor through preview",
    async () => {
      onTestFinished(enableIframeLoading());
      const selectedFile = { rootPath: "/repo", relativePath: "examples/nested/page.HTM" };
      readTextFileMock.mockResolvedValue(textFileResult(selectedFile, "before"));
      const shell = {
        ...createUnavailableShellBridge(),
        getArtifactPreviewEnvironment: async () => ({
          bootstrapUrl: "about:blank",
          htmlPreviewBootstrapUrl: "about:blank",
          scriptedHtml: { supported: true as const },
        }),
      };
      render(
        <ShellPlatformContext.Provider value={shell}>
          {renderPreview({ selectedFile })}
        </ShellPlatformContext.Provider>,
      );
      const source = await screen.findByRole("radio", { name: "Source" });
      expect(source.getAttribute("aria-checked")).toBe("true");
      expect(screen.getByTitle(selectedFile.relativePath).textContent).toBe(
        selectedFile.relativePath,
      );
      expect(screen.getByText("page.HTM")).toBeTruthy();
      expect(readSaveAction()).toBeNull();
      expect(document.querySelector("iframe")).toBeNull();
      editFile("<h1>Draft</h1>");
      await waitForDirtyFile();
      const preview = screen.getByRole("radio", { name: "Preview" });
      fireEvent.click(preview);
      const title = "examples/nested/page.HTM HTML preview";
      const frame = await screen.findByTitle(title);
      fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
      expect(readSaveAction()).toBeNull();
      expect(writeTextFileMock).not.toHaveBeenCalled();
      fireEvent.click(source);
      expect(screen.queryByRole("group", { name: "Zoom" })).toBeNull();
      fireEvent.click(preview);
      expect(screen.getByTitle(title)).toBe(frame);
      expect(screen.getByText("110%")).toBeTruthy();
      fireEvent.click(source);
      editFile("<h1>Updated</h1>");
      expect(screen.getByTitle(title)).toBe(frame);
      fireEvent.click(preview);
      const updated = screen.getByTitle(title);
      expect(updated).not.toBe(frame);
      fireEvent.click(screen.getByRole("button", { name: "Reload preview" }));
      expect(screen.getByTitle(title)).not.toBe(updated);
      expect(screen.getByText("110%")).toBeTruthy();
      fireEvent.click(source);
      expect(codeViewMountCount).toBe(1);
      await dispatchPreviewSaveShortcut();
      await waitForCleanFile();
      expect(writeTextFileMock).toHaveBeenCalledWith(
        expect.objectContaining({ contents: "<h1>Updated</h1>" }),
      );
    },
  );

  for (const [file, mime, tag] of [
    ["track.wav", "audio/wav", "audio"],
    ["clip.webm", "video/webm", "video"],
  ] as const) {
    previewTest(
      `streams ${file} with playback controls and stops after a decode error`,
      async () => {
        const selectedFile = { rootPath: "/repo", relativePath: file };
        readTextFileMock.mockResolvedValue({
          ...selectedFile,
          kind: "media",
          mime,
          streamId: "test-stream",
          size: 3,
          mtimeMs: 1,
          revision: "rev",
        });
        const shell = {
          ...createUnavailableShellBridge(),
          resolveMediaSource: async (id: string) => ({
            src: `https://host.test/media-preview/${id}`,
            crossOrigin: "anonymous" as const,
          }),
        };
        render(
          <ShellPlatformContext.Provider value={shell}>
            {renderPreview({ selectedFile })}
          </ShellPlatformContext.Provider>,
        );
        const player = await screen.findByLabelText(file);
        expect(player.localName).toBe(tag);
        expect(player.hasAttribute("controls")).toBe(true);
        await waitFor(() =>
          expect(player.getAttribute("src")).toBe("https://host.test/media-preview/test-stream"),
        );
        expect(readSaveAction()).toBeNull();
        fireEvent.error(player);
        expect(screen.getByRole("alert").textContent).toContain("Cannot play");
        expect(player.hasAttribute("src")).toBe(false);
      },
    );
  }

  previewTest("retains the current access mode while the next image is loading", async () => {
    const selectedFile: TaskExecutionSelectedFile = {
      rootPath: "/repo",
      relativePath: "first.png",
    };
    const result = imageFileResult(selectedFile);
    const nextRead = Promise.withResolvers<WorkspaceTextFileReadResult>();
    readTextFileMock.mockImplementation((input) =>
      input.relativePath === "first.png" ? Promise.resolve(result) : nextRead.promise,
    );
    const view = render(renderPreview({ selectedFile }));
    try {
      await screen.findByRole("img", { name: "first.png" });
      await act(async () =>
        view.rerender(
          renderPreview({
            selectedFile: { ...selectedFile, access: "local" },
          }),
        ),
      );
      await screen.findByTitle("/repo/first.png");
      await waitFor(() =>
        expect(
          latestQueryClient?.getQueryData<WorkspaceTextFileReadResult>(
            filesystemQueryKeys.image(TEST_RUNNER_ID, "/repo", "first.png", { kind: "local" }),
          ),
        ).toBe(result),
      );
      await act(async () =>
        view.rerender(
          renderPreview({
            selectedFile: {
              ...selectedFile,
              relativePath: "next.png",
              access: "local",
            },
          }),
        ),
      );
      await waitFor(() =>
        expect(readTextFileMock).toHaveBeenCalledWith({
          runnerId: TEST_RUNNER_ID,
          rootPath: "/repo",
          relativePath: "next.png",
          scope: { kind: "local" },
        }),
      );
      expect(screen.getByTitle("/repo/first.png")).toBeTruthy();
    } finally {
      view.unmount();
      await act(async () => nextRead.resolve({ ...result, relativePath: "next.png" }));
    }
  });
  previewTest(
    "shows a local image without mounting the code editor and reports decode failure",
    async () => {
      const selectedFile: TaskExecutionSelectedFile = {
        rootPath: "/tmp",
        relativePath: "screen.png",
        access: "local",
      };
      readTextFileMock.mockResolvedValue(
        imageFileResult(selectedFile, { width: 800, height: 600 }),
      );
      const view = render(renderPreview({ selectedFile }));
      const image = await screen.findByRole("img", { name: "screen.png" });
      expect(image.getAttribute("src")).toMatch(/^blob:/);
      expect(image.getAttribute("width")).toBe("800");
      expect(image.getAttribute("height")).toBe("600");
      expect(screen.getByText(/800 × 600/)).toBeTruthy();
      expect(screen.queryByLabelText("Code editor")).toBeNull();
      expect(readSaveAction()).toBeNull();
      expect(readTextFileMock).toHaveBeenCalledWith(localRequest(selectedFile));
      const fit = screen.getByRole("button", { name: "Fit image" });
      expect(fit.getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
      expect(fit.getAttribute("aria-pressed")).toBe("false");
      expect(screen.getByText("110%")).toBeTruthy();
      fireEvent.click(fit);
      expect(fit.getAttribute("aria-pressed")).toBe("true");
      fireEvent.error(image);
      expect(screen.getByText(/The image could not be displayed/)).toBeTruthy();
      view.unmount();
    },
  );

  // The real rich editor loads Tiptap and its Markdown extensions on first use.
  previewTest(
    "opens Markdown in the rich editor and saves local drafts without a workspace branch",
    async () => {
      const selectedFile: TaskExecutionSelectedFile = {
        rootPath: "/tmp",
        relativePath: "report.md",
        access: "local",
      };
      readTextFileMock.mockResolvedValue(textFileResult(selectedFile, "# Report\n"));
      const view = render(renderPreview({ selectedFile }, "light", () => {}, null, true));
      await screen.findByRole("heading", { name: "Report" });
      expect(screen.queryByLabelText("Code editor")).toBeNull();
      expect(screen.queryByRole("button", { name: "Insert image" })).toBeNull();
      expect(screen.queryByRole("status", { name: "Unsaved changes" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Paragraph" }));
      await waitForDirtyFile();
      await dispatchPreviewSaveShortcut();
      await waitForCleanFile();
      expect(writeTextFileMock).toHaveBeenCalledWith({
        ...localRequest(selectedFile),
        contents: "Report",
        revision: "revision:# Report\n",
      });
      writeTextFileMock.mockClear();
      fireEvent.click(screen.getByRole("button", { name: /^Markdown$/ }));
      const source = await screen.findByRole("textbox", { name: "Markdown source" });
      expect(source).toHaveProperty("value", "Report");
      fireEvent.change(source, { target: { value: "# Changed\n" } });
      await waitForDirtyFile();
      expect(leavePolicyOf(previewStore(selectedFile).get())).toBe("confirm");
      await dispatchPreviewSaveShortcut();
      await waitForCleanFile();
      expect(writeTextFileMock).toHaveBeenCalledWith({
        ...localRequest(selectedFile),
        contents: "# Changed\n",
        revision: "revision:# Report\n:saved",
      });
      expect(source.isConnected).toBe(true);
      expect(screen.getByRole("textbox", { name: "Markdown source" })).toBe(source);
      expect(source).toHaveProperty("value", "# Changed\n");
      view.unmount();
    },
    5000,
  );

  for (const mode of ["Visual", "Markdown"] as const) {
    // Each case mounts the real rich editor.
    previewTest(
      `a focus request moves focus into the ${mode} editor of a Markdown file`,
      async () => {
        await withAnimationFrameTestDriver(async (frames) => {
          const selectedFile: TaskExecutionSelectedFile = {
            rootPath: "/tmp",
            relativePath: "report.md",
            access: "local",
          };
          readTextFileMock.mockResolvedValue(textFileResult(selectedFile, "# Report\n"));
          const onDone = mock(() => {});
          const view = render(renderPreview({ selectedFile }));
          try {
            await screen.findByRole("heading", { name: "Report" }, { timeout: 4_000 });
            let content: HTMLElement;
            if (mode === "Markdown") {
              fireEvent.click(screen.getByRole("button", { name: "Markdown" }));
              content = screen.getByRole("textbox", { name: "Markdown source" });
              fireEvent.change(content, { target: { value: "# Changed\n" } });
            } else {
              fireEvent.click(screen.getByRole("button", { name: "Paragraph" }));
              const editor = view.container.querySelector(".tiptap");
              if (!(editor instanceof HTMLElement)) throw new Error("Expected the Visual editor");
              content = editor;
            }
            await waitForDirtyFile();
            await frames.flushFrames();
            content.blur();
            expect(document.activeElement === content).toBe(false);

            view.rerender(renderPreview({ selectedFile, focus: { request: 1, onDone } }));
            // Tiptap moves focus on the next frame.
            await frames.flushFrames();

            expect(document.activeElement === content).toBe(true);
            expect(onDone).toHaveBeenCalledTimes(1);
            await waitForDirtyFile();
          } finally {
            view.unmount();
          }
        });
      },
      5_000,
    );
  }

  previewTest("keeps the previous file visible through the next read and highlight", async () => {
    let notifyStatsChanged: (() => void) | undefined;
    const highlightedCacheKeys = new Set([
      JSON.stringify([taskExecutionSelectedFileKey(firstFile), "revision:const first = true;"]),
    ]);
    const cachedResult: RenderFileResult = {
      result: { code: [], themeStyles: "", baseThemeType: undefined },
      options: { theme: "one-light", useTokenTransformer: false, tokenizeMaxLineLength: 0 },
    };
    const primeHighlight = mock(async () => undefined);
    workerPoolMock = {
      getFileResultCache: mock((file) =>
        file.cacheKey && highlightedCacheKeys.has(file.cacheKey) ? cachedResult : undefined,
      ),
      primeFileHighlightCache: primeHighlight,
      subscribeToStatChanges: mock((callback) => {
        notifyStatsChanged = callback;
        return () => undefined;
      }),
    };
    const pendingRead = Promise.withResolvers<WorkspaceTextFileReadResult>();
    const view = render(renderPreview({ selectedFile: firstFile }));

    const previous = await screen.findByText("const first = true;");
    readTextFileMock.mockImplementationOnce(() => pendingRead.promise);
    view.rerender(renderPreview({ selectedFile: secondFile }));

    await waitFor(() => expect(readTextFileMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTitle("src/first.ts")).toBeTruthy();
    expect(screen.getByText("const first = true;")).toBe(previous);
    expect(screen.queryByText("Loading...")).toBeNull();
    expect(screen.queryByText("Loading file…")).toBeNull();
    expect(firstCodeViewItem().edit).toBe(false);
    expect(screen.getByLabelText("Selected file preview").getAttribute("aria-busy")).toBe("true");

    const secondCacheKey = JSON.stringify([
      taskExecutionSelectedFileKey(secondFile),
      "revision:const second = true;",
    ]);
    await runAsyncUiAction(() =>
      pendingRead.resolve(textFileResult(secondFile, "const second = true;")),
    );
    await waitFor(() =>
      expect(primeHighlight).toHaveBeenCalledWith(
        expect.objectContaining({ cacheKey: secondCacheKey }),
      ),
    );
    expect(screen.getByText("const first = true;")).toBe(previous);
    expect(screen.queryByText("const second = true;")).toBeNull();
    expect(screen.getByLabelText("Selected file preview").getAttribute("aria-busy")).toBe("true");

    highlightedCacheKeys.add(secondCacheKey);
    act(() => notifyStatsChanged?.());

    await screen.findByText("const second = true;");
    expect(screen.getByTitle("src/second.ts")).toBeTruthy();
    expect(screen.getByLabelText("Selected file preview").getAttribute("aria-busy")).toBe("false");
  });

  previewTest("clears the busy state when the next file fails to load", async () => {
    const view = render(renderPreview({ selectedFile: firstFile }));

    await screen.findByText("const first = true;");
    readTextFileMock.mockImplementationOnce(async () => {
      throw new Error("Second file failed.");
    });
    view.rerender(renderPreview({ selectedFile: secondFile }));

    await screen.findByText("Second file failed.");
    expect(screen.getByLabelText("Selected file preview").getAttribute("aria-busy")).toBe("false");
  });

  previewTest(
    "remounts CodeView when the loaded file changes so scroll starts at the top",
    async () => {
      secondFileReadMode = "resolve";
      const view = render(renderPreview({ selectedFile: firstFile }));

      await screen.findByText("const first = true;");
      expect(codeViewMountCount).toBe(1);

      view.rerender(renderPreview({ selectedFile: secondFile }));

      await screen.findByText("const second = true;");
      expect(codeViewMountCount).toBe(2);
      expect(codeViewUnmountCount).toBe(1);
    },
  );

  previewTest("does not capture Save outside the preview", async () => {
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    const outsideInput = document.createElement("input");
    document.body.append(outsideInput);
    outsideInput.focus();

    fireEvent.keyDown(outsideInput, { key: "s", ctrlKey: true });

    expect(writeTextFileMock).not.toHaveBeenCalled();
    outsideInput.remove();
  });

  previewTest("captures Cmd/Ctrl+S for a clean preview without writing", async () => {
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");

    const event = await dispatchPreviewSaveShortcut();

    expect(event.defaultPrevented).toBe(true);
    expect(writeTextFileMock).not.toHaveBeenCalled();
  });

  previewTest("keeps unsupported files read-only and shows the host message", async () => {
    readTextFileMock.mockImplementationOnce(async () => unsupportedFileResult(firstFile));

    render(renderPreview({ selectedFile: firstFile }));

    await screen.findByText("Binary files cannot be previewed as text.");
    expect(latestCodeViewProps).toBeNull();
    expect(readSaveAction()).toBeNull();
  });

  previewTest("keeps failed reads out of the editor", async () => {
    readTextFileMock.mockImplementationOnce(async () => {
      throw new Error("Unable to read file 'src/first.ts'.");
    });

    render(renderPreview({ selectedFile: firstFile }));

    await screen.findByText("Unable to read file 'src/first.ts'.");
    expect(latestCodeViewProps).toBeNull();
    expect(readSaveAction()).toBeNull();
  });

  previewTest("keeps editor sessions distinct when file paths contain separators", async () => {
    const firstCollisionFile = { rootPath: "/tmp/team:one", relativePath: "src/a.ts" };
    const secondCollisionFile = { rootPath: "/tmp/team", relativePath: "one:src/a.ts" };
    readTextFileMock.mockImplementation(
      async (input: { rootPath: string; relativePath: string }) => {
        const selectedFile =
          input.rootPath === firstCollisionFile.rootPath ? firstCollisionFile : secondCollisionFile;
        const contents = selectedFile === firstCollisionFile ? "first contents" : "second contents";
        return textFileResult(selectedFile, contents);
      },
    );
    const view = render(renderPreview({ selectedFile: firstCollisionFile }));
    await screen.findByText("first contents");
    const firstItem = firstCodeViewItem();
    editFile("first draft");
    await waitForDirtyFile();

    view.rerender(renderPreview({ selectedFile: secondCollisionFile }));

    await screen.findByText("second contents");
    expect(firstCodeViewItem()?.id).not.toBe(firstItem?.id);
  });

  for (const { outcome, saving } of [
    { outcome: "unsupported", saving: false },
    { outcome: "failed", saving: true },
  ] as const) {
    previewTest(
      `retains the editor when a disk refresh returns ${outcome}, pending save=${saving}`,
      async () => {
        render(renderPreview({ selectedFile: firstFile }));
        await screen.findByText("const first = true;");
        editFile("local draft");
        await waitForDirtyFile();
        const pendingSave = Promise.withResolvers<WorkspaceTextFileWriteResult>();
        if (saving) {
          writeTextFileMock.mockImplementationOnce(() => pendingSave.promise);
          await runAsyncUiAction(saveActionClick());
          await waitFor(() => expect(readSaveAction("Saving file")).not.toBeNull());
        }
        readTextFileMock.mockImplementationOnce(async () => {
          if (outcome === "failed") throw new Error("Refresh failed.");
          return unsupportedFileResult(firstFile);
        });

        await refreshFiles();

        await waitFor(() => expect(readTextFileMock).toHaveBeenCalledTimes(2));
        const message =
          outcome === "failed" ? "Refresh failed." : "Binary files cannot be previewed as text.";
        await screen.findByText(message);
        expect(screen.getByRole("alert").textContent).toContain(message);
        expect(screen.getByTestId("mock-code-view")).toBeTruthy();
        expect(codeViewMountCount).toBe(1);
        expect(codeViewUnmountCount).toBe(0);
        expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
        const recovery = Promise.withResolvers<WorkspaceTextFileReadResult>();
        readTextFileMock.mockImplementationOnce(() => recovery.promise);
        let refresh: Promise<void> | undefined;
        await act(async () => {
          refresh = latestQueryClient?.invalidateQueries();
        });
        await waitFor(() => expect(readTextFileMock).toHaveBeenCalledTimes(3));
        expect(screen.getByRole("alert").textContent).toContain(message);
        await runAsyncUiAction(() =>
          recovery.resolve(textFileResult(firstFile, "current disk content")),
        );
        await refresh;
        await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
        expect(codeViewMountCount).toBe(1);
        expect(codeViewUnmountCount).toBe(0);
        await waitForDirtyFile();
        if (saving) {
          await act(async () => {
            pendingSave.resolve(textFileWriteResult(firstFile, "local draft", "saved-draft"));
            await pendingSave.promise;
          });
          await waitForCleanFile();
        } else {
          await runAsyncUiAction(saveActionClick());
        }
        expect(writeTextFileMock.mock.calls[0]?.[0]).toMatchObject({ contents: "local draft" });
      },
    );
  }

  previewTest("shows a clean file's refreshed unsupported state", async () => {
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    readTextFileMock.mockImplementationOnce(async () => unsupportedFileResult(firstFile));

    await refreshFiles();

    await screen.findByText("Binary files cannot be previewed as text.");
    expect(screen.queryByTestId("mock-code-view")).toBeNull();
    expect(readSaveAction()).toBeNull();
  });

  previewTest("shows a clean file's background refresh error", async () => {
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    readTextFileMock.mockImplementationOnce(async () => {
      throw new Error("Refresh failed.");
    });

    await refreshFiles();

    await screen.findByText("Refresh failed.");
    expect(screen.queryByTestId("mock-code-view")).toBeNull();
    expect(readSaveAction()).toBeNull();
  });

  previewTest(
    "opens in edit mode and saves without replacing Pierre's editor document",
    async () => {
      const policies = recordLeavePolicies(previewStore(firstFile));
      const onFileSaved = mock(() => {});

      render(
        renderPreview(
          { selectedFile: firstFile, focus: { request: 1, onDone: () => {} } },
          "light",
          onFileSaved,
        ),
      );

      await screen.findByText("const first = true;");
      await waitFor(() => expect(firstCodeViewItem()?.edit).toBe(true));
      const firstItem = firstCodeViewItem();
      // Download is a header button. The menu comes last, and it holds Save.
      const header = screen.getByRole("button", { name: "More file actions" }).parentElement;
      expect(
        Array.from(header?.querySelectorAll(":scope > button") ?? [], (button) =>
          button.getAttribute("aria-label"),
        ),
      ).toEqual(["Download", "More file actions"]);
      expect(readSaveAction()?.disabled).toBe(true);
      expect(screen.queryByRole("status")).toBeNull();
      expect(firstItem?.version).toBe(1);
      expect(firstItem?.file.cacheKey).toBe(
        JSON.stringify([taskExecutionSelectedFileKey(firstFile), "revision:const first = true;"]),
      );
      const providerFactory = editProviderFactories.at(-1);
      const editorOptions = latestCodeViewProps?.editorOptions;
      const attachedEditor = createAttachedEditor(editorOptions);
      const focus = spyOn(attachedEditor, "focus").mockImplementation(() => {});
      attachEditor(editorOptions, attachedEditor);
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      editFile("const first = false;\n");
      await waitForDirtyFile();
      expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
      await runAsyncUiAction(saveActionClick());

      await waitFor(() => expect(writeTextFileMock).toHaveBeenCalledTimes(1));
      expect(writeTextFileMock).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        rootPath: "/repo",
        relativePath: "src/first.ts",
        contents: "const first = false;\n",
        revision: "revision:const first = true;",
      });
      await waitForCleanFile();
      expect(screen.queryByRole("status")).toBeNull();
      expect(firstCodeViewItem()).toMatchObject({
        edit: true,
        version: firstItem?.version,
        file: {
          cacheKey: firstItem?.file.cacheKey,
          contents: "const first = false;\n",
        },
      });
      expect(editProviderFactories.at(-1)).toBe(providerFactory);
      expect(latestCodeViewProps?.editorOptions).toBe(editorOptions);
      expect(focus).toHaveBeenCalledTimes(1);
      expect(codeViewMountCount).toBe(1);
      expect(policies).toEqual(["allow", "confirm", "defer", "allow"]);
      expect(onFileSaved).toHaveBeenCalledTimes(1);
    },
  );
  for (const access of [undefined, "local"] as const) {
    previewTest(
      `a chat preview sends its session only for files in its directory, access=${access}`,
      async () => {
        const chat = { workspaceId: "workspace", sessionId: "chat" };
        const selectedFile: TaskExecutionSelectedFile = access
          ? { ...firstFile, access }
          : firstFile;
        const scope = access ? { kind: access } : { kind: "chat", session: chat };
        render(renderPreview({ selectedFile }, "light", () => {}, null, false, chat));
        await screen.findByText("const first = true;");
        expect(readTextFileMock).toHaveBeenCalledWith({
          runnerId: TEST_RUNNER_ID,
          rootPath: "/repo",
          relativePath: "src/first.ts",
          scope,
        });
        editFile("changed");
        await waitForDirtyFile();
        await dispatchPreviewSaveShortcut();
        await waitForCleanFile();
        expect(writeTextFileMock).toHaveBeenCalledWith({
          runnerId: TEST_RUNNER_ID,
          rootPath: "/repo",
          relativePath: "src/first.ts",
          contents: "changed",
          revision: "revision:const first = true;",
          scope,
        });
      },
    );
  }

  previewTest("restores saved contents after a clean editor remount", async () => {
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    const firstItem = firstCodeViewItem();
    const firstCacheKey = firstItem?.file.cacheKey;
    const attachedEditor = createAttachedEditor(latestCodeViewProps?.editorOptions);
    spyOn(attachedEditor, "focus").mockImplementation(() => {});
    attachEditor(latestCodeViewProps?.editorOptions, attachedEditor);

    editFile("const first = false;");
    await runAsyncUiAction(saveActionClick());
    await waitForCleanFile();

    readTextFileMock.mockImplementationOnce(async () => {
      throw new Error("Refresh failed.");
    });
    await refreshFiles();
    await screen.findByText("Refresh failed.");
    expect(screen.queryByTestId("mock-code-view")).toBeNull();

    readTextFileMock.mockImplementationOnce(async () =>
      textFileWriteResult(firstFile, "const first = false;", "revision:const first = true;:saved"),
    );
    await refreshFiles();

    await screen.findByText("const first = false;");
    expect(firstCodeViewItem()).toMatchObject({
      version: firstItem?.version,
      file: {
        contents: "const first = false;",
      },
    });
    expect(firstCodeViewItem()?.file.cacheKey).not.toBe(firstCacheKey);
    expect(firstCodeViewItem()?.file.cacheKey).toBe(
      JSON.stringify([
        taskExecutionSelectedFileKey(firstFile),
        "revision:const first = true;:saved",
      ]),
    );
    expect(codeViewMountCount).toBe(2);
  });

  previewTest("uses the saved revision for a second edit and Cmd/Ctrl+S", async () => {
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    await waitFor(() => expect(firstCodeViewItem()?.edit).toBe(true));

    const editAndSave = async (contents: string) => {
      const expectedWriteCount = writeTextFileMock.mock.calls.length + 1;
      editFile(contents);
      await waitForDirtyFile();
      const event = await dispatchPreviewSaveShortcut();
      expect(event.defaultPrevented).toBe(true);
      await waitFor(() => expect(writeTextFileMock).toHaveBeenCalledTimes(expectedWriteCount));
      await waitForCleanFile();
    };

    await editAndSave("first save");
    await editAndSave("second save");

    expect(writeTextFileMock).toHaveBeenCalledTimes(2);
    expect(writeTextFileMock.mock.calls[1]?.[0]).toMatchObject({
      contents: "second save",
      revision: "revision:const first = true;:saved",
    });
    expect(writeTextFileMock.mock.calls[1]?.[0]).not.toHaveProperty("expectedBranch");
  });

  previewTest("ignores a completed save after the active editor session changes", async () => {
    secondFileReadMode = "resolve";
    const pendingWrite = Promise.withResolvers<WorkspaceTextFileWriteResult>();
    writeTextFileMock.mockImplementationOnce(() => pendingWrite.promise);
    const view = render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    editFile("first draft");
    await runAsyncUiAction(saveActionClick());
    await waitFor(() => expect(writeTextFileMock).toHaveBeenCalledTimes(1));

    view.rerender(renderPreview({ selectedFile: secondFile }));
    await screen.findByText("const second = true;");
    const policies = recordLeavePolicies(previewStore(secondFile));
    await act(async () => {
      pendingWrite.resolve(textFileWriteResult(firstFile, "first draft", "saved-first"));
      await pendingWrite.promise;
    });

    await waitFor(() => expect(readSaveAction()?.disabled).toBe(true));
    expect(policies).toEqual(["allow"]);
    expect(screen.getByText("const second = true;")).toBeTruthy();
  });

  previewTest("keeps a failed draft dirty and shows the save error", async () => {
    writeTextFileMock.mockImplementationOnce(async () => {
      throw new Error("Permission denied while saving this file.");
    });
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    await waitFor(() => expect(firstCodeViewItem()?.edit).toBe(true));

    editFile("draft");
    await waitFor(() => expect(readSaveAction()).not.toBeNull());
    await runAsyncUiAction(saveActionClick());

    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toContain("Permission denied");
    expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
    expect(firstCodeViewItem()).toMatchObject({ edit: true, version: 1 });

    await runAsyncUiAction(saveActionClick());
    await waitFor(() => expect(writeTextFileMock).toHaveBeenCalledTimes(2));
    await waitForCleanFile();
    expect(writeTextFileMock.mock.calls[1]?.[0]).toMatchObject({ contents: "draft" });
  });

  previewTest(
    "absolute workspace links keep drafts and block saves after a branch change with the same revision",
    async () => {
      hostClient.filesystemResolvePath = async () => "/repo";
      readTextFileMock.mockImplementation(async (file: TaskExecutionSelectedFile) =>
        textFileResult(file, "const first = true;"),
      );
      function Preview({ branch }: { branch: string }): ReactElement {
        const [file, setFile] = useState<TaskExecutionSelectedFile | null>(null);
        return (
          <ChatFileLinkProvider
            owner={{
              kind: "workspace",
              workspaceId: "workspace-1",
              runnerId: TEST_RUNNER_ID,
              repoPath: "/repo",
              workingDirectory: "/repo-alias",
              ownerKey: "session",
              onSelectFile: setFile,
            }}
          >
            <AgentChatMarkdownRenderer markdown="[first file](/repo/src/first.ts)" />
            {file && (
              <TaskExecutionSelectedFilePreview
                runnerId={TEST_RUNNER_ID}
                selectedFile={file}
                focus={NO_FOCUS_REQUEST}
                store={previewStore(file)}
                onFileSaved={() => {}}
                branch={branch}
                requireBranch
              />
            )}
          </ChatFileLinkProvider>
        );
      }
      const content = (branch: string) => (
        <PreviewTestProviders>
          <Preview branch={branch} />
        </PreviewTestProviders>
      );
      const view = render(content("branch:main"));
      fireEvent.click(view.getByRole("link", { name: "first file" }));
      await screen.findByText("const first = true;");
      editFile("draft");
      await waitForDirtyFile();

      view.rerender(content("branch:feature"));

      expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
      expect(readSaveAction()?.disabled).toBe(true);
      expect(screen.getByRole("alert").textContent).toContain("current branch");
      expect((await dispatchPreviewSaveShortcut("metaKey")).defaultPrevented).toBe(true);
      expect(writeTextFileMock).toHaveBeenCalledTimes(0);

      await reviewLatestVersion();
      await screen.findByRole("dialog", { name: "Review latest file" });
      expect(screen.getByLabelText("Latest file contents").textContent).toBe("const first = true;");
      await runAsyncUiAction(() =>
        fireEvent.click(screen.getByRole("button", { name: "Allow overwrite on save" })),
      );
      await waitFor(() => expect(readSaveAction()?.disabled).toBe(false));
      await runAsyncUiAction(saveActionClick());

      await waitFor(() => expect(writeTextFileMock).toHaveBeenCalledTimes(1));
      expect(writeTextFileMock.mock.calls[0]?.[0]).toMatchObject({
        rootPath: "/repo",
        relativePath: "src/first.ts",
        contents: "draft",
        revision: "revision:const first = true;",
        expectedBranch: "branch:feature",
      });
    },
  );

  previewTest("saves a draft with its branch while a branch check runs", async () => {
    const model = { selectedFile: firstFile };
    const view = render(renderPreview(model, "light", undefined, "branch:main", true));
    await screen.findByText("const first = true;");
    editFile("draft");
    await waitForDirtyFile();

    view.rerender(renderPreview(model, "light", undefined, null, true));
    // The check gives back the branch in most cases, so the draft shows no error while it runs.
    expect(screen.queryByRole("alert")).toBeNull();
    await runAsyncUiAction(saveActionClick());
    await waitFor(() => expect(writeTextFileMock).toHaveBeenCalledTimes(1));
    expect(writeTextFileMock.mock.calls[0]?.[0]).toMatchObject({
      contents: "draft",
      expectedBranch: "branch:main",
    });
  });

  previewTest("a view that opens a draft of a shared store shows the draft text", async () => {
    const store = createFileEditorStore();
    const model = { selectedFile: firstFile };
    const renderView = () =>
      renderPreview(model, "light", undefined, null, false, undefined, store);
    const first = render(renderView());
    await screen.findByText("const first = true;");
    editFile("draft");
    await waitForDirtyFile();
    first.unmount();
    latestCodeViewProps = null;

    await runAsyncUiAction(() => render(renderView()));

    expect(firstCodeViewItem().file.contents).toBe("draft");
    expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
  });

  previewTest("keeps the checked branch of a draft that starts during a branch check", async () => {
    const model = { selectedFile: firstFile };
    const view = render(renderPreview(model, "light", undefined, "branch:main", true));
    await screen.findByText("const first = true;");

    view.rerender(renderPreview(model, "light", undefined, null, true));
    editFile("draft");
    await waitForDirtyFile();
    view.rerender(renderPreview(model, "light", undefined, "branch:main", true));

    expect(screen.queryByRole("alert")).toBeNull();
    await runAsyncUiAction(saveActionClick());
    await waitFor(() => expect(writeTextFileMock).toHaveBeenCalledTimes(1));
    expect(writeTextFileMock.mock.calls[0]?.[0]).toMatchObject({
      contents: "draft",
      expectedBranch: "branch:main",
    });
  });

  previewTest("asks for a branch read when a draft starts before the branch is known", async () => {
    const model = { selectedFile: firstFile };
    render(renderPreview(model, "light", undefined, null, true));
    await screen.findByText("const first = true;");
    editFile("draft");
    await waitForDirtyFile();

    expect(screen.getByRole("alert").textContent).toContain("Retry the branch read");
    expect(readSaveAction()?.disabled).toBe(true);
  });

  previewTest("lets a clean preview start a draft after a branch change", async () => {
    const model = { selectedFile: firstFile };
    const view = render(renderPreview(model, "light", undefined, "main"));
    await screen.findByText("const first = true;");

    view.rerender(renderPreview(model, "light", undefined, "feature"));
    editFile("new draft");

    await waitForDirtyFile();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(readSaveAction()?.disabled).toBe(false);
  });

  previewTest("drops a review result if the branch changes while the file loads", async () => {
    const pendingReview = Promise.withResolvers<WorkspaceTextFileReadResult>();
    const model = { selectedFile: firstFile };
    const view = render(renderPreview(model, "light", undefined, "main"));
    await screen.findByText("const first = true;");
    editFile("draft");
    await waitForDirtyFile();
    view.rerender(renderPreview(model, "light", undefined, "feature"));
    readTextFileMock.mockImplementationOnce(() => pendingReview.promise);
    await reviewLatestVersion();

    view.rerender(renderPreview(model, "light", undefined, "other"));
    await act(async () => {
      pendingReview.resolve(textFileResult(firstFile, "const first = true;"));
      await pendingReview.promise;
    });

    expect(screen.queryByRole("dialog", { name: "Review latest file" })).toBeNull();
    expect(readSaveAction()?.disabled).toBe(true);
    expect(writeTextFileMock).toHaveBeenCalledTimes(0);
  });

  previewTest("closes a loaded review when the branch changes again", async () => {
    const model = { selectedFile: firstFile };
    const view = render(renderPreview(model, "light", undefined, "main"));
    await screen.findByText("const first = true;");
    editFile("draft");
    await waitForDirtyFile();
    view.rerender(renderPreview(model, "light", undefined, "feature"));
    await reviewLatestVersion();
    const review = await screen.findByRole("dialog", { name: "Review latest file" });

    view.rerender(renderPreview(model, "light", undefined, "other"));

    await waitFor(() => expect(review.isConnected).toBe(false));
    await waitFor(() => expect(readSaveAction()?.disabled).toBe(true));
    expect(writeTextFileMock).toHaveBeenCalledTimes(0);
  });

  previewTest("shows a failed branch review and keeps the draft blocked", async () => {
    const model = { selectedFile: firstFile };
    const view = render(renderPreview(model, "light", undefined, "main"));
    await screen.findByText("const first = true;");
    editFile("draft");
    await waitForDirtyFile();
    view.rerender(renderPreview(model, "light", undefined, "feature"));
    readTextFileMock.mockImplementationOnce(async () => {
      throw new Error("Read denied.");
    });

    await reviewLatestVersion();

    await screen.findByText("Read denied.");
    expect(readSaveAction()?.disabled).toBe(true);
    expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
    expect(writeTextFileMock).toHaveBeenCalledTimes(0);
  });

  previewTest("reviews the latest file and rebases a stale draft without losing it", async () => {
    readTextFileMock.mockImplementationOnce(async () =>
      textFileResult(firstFile, "const first = true;"),
    );
    readTextFileMock.mockImplementationOnce(async () =>
      textFileResult(firstFile, "const external = true;"),
    );
    writeTextFileMock.mockImplementationOnce(async () => {
      throw staleRevisionError(firstFile);
    });
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    editFile("local draft");

    await runAsyncUiAction(saveActionClick());
    await screen.findByText("The file changed after it was loaded.");
    const blockedSaveEvent = await dispatchPreviewSaveShortcut("metaKey");
    expect(blockedSaveEvent.defaultPrevented).toBe(true);
    expect(writeTextFileMock).toHaveBeenCalledTimes(1);
    await reviewLatestVersion();

    await screen.findByRole("dialog", { name: "Review latest file" });
    expect(screen.getByLabelText("Latest file contents").textContent).toBe(
      "const external = true;",
    );
    await runAsyncUiAction(() =>
      fireEvent.click(screen.getByRole("button", { name: "Allow overwrite on save" })),
    );
    await waitForDirtyFile();
    await runAsyncUiAction(saveActionClick());
    await waitFor(() => expect(writeTextFileMock).toHaveBeenCalledTimes(2));

    expect(writeTextFileMock.mock.calls[1]?.[0]).toMatchObject({
      contents: "local draft",
      revision: "revision:const external = true;",
    });
  });

  previewTest("restores accepted conflict contents after a clean editor remount", async () => {
    readTextFileMock.mockImplementationOnce(async () =>
      textFileResult(firstFile, "const first = true;"),
    );
    readTextFileMock.mockImplementationOnce(async () =>
      textFileResult(firstFile, "const external = true;"),
    );
    writeTextFileMock.mockImplementationOnce(async () => {
      throw staleRevisionError(firstFile);
    });
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    const firstItem = firstCodeViewItem();
    editFile("const external = true;");

    await runAsyncUiAction(saveActionClick());
    await screen.findByText("The file changed after it was loaded.");
    await reviewLatestVersion();
    await screen.findByRole("dialog", { name: "Review latest file" });
    await runAsyncUiAction(() =>
      fireEvent.click(screen.getByRole("button", { name: "Allow overwrite on save" })),
    );
    await waitForCleanFile();

    readTextFileMock.mockImplementationOnce(async () => {
      throw new Error("Refresh failed.");
    });
    await refreshFiles();
    await screen.findByText("Refresh failed.");
    expect(screen.queryByTestId("mock-code-view")).toBeNull();

    readTextFileMock.mockImplementationOnce(async () =>
      textFileResult(firstFile, "const external = true;"),
    );
    await refreshFiles();

    await screen.findByText("const external = true;");
    expect(firstCodeViewItem()).toMatchObject({
      version: firstItem?.version,
      file: {
        contents: "const external = true;",
      },
    });
    expect(firstCodeViewItem()?.file.cacheKey).not.toBe(firstItem?.file.cacheKey);
    expect(firstCodeViewItem()?.file.cacheKey).toBe(
      JSON.stringify([taskExecutionSelectedFileKey(firstFile), "revision:const external = true;"]),
    );
    expect(codeViewMountCount).toBe(2);
  });

  previewTest(
    "ignores a conflict review that resolves after another file is selected",
    async () => {
      const pendingReview = Promise.withResolvers<WorkspaceTextFileReadResult>();
      writeTextFileMock.mockImplementationOnce(async () => {
        throw staleRevisionError(firstFile);
      });
      const view = render(renderPreview({ selectedFile: firstFile }));
      await screen.findByText("const first = true;");
      editFile("local draft");
      await runAsyncUiAction(saveActionClick());
      await screen.findByText("The file changed after it was loaded.");
      readTextFileMock.mockImplementationOnce(() => pendingReview.promise);
      await reviewLatestVersion();

      secondFileReadMode = "resolve";
      view.rerender(renderPreview({ selectedFile: secondFile }));
      await screen.findByText("const second = true;");
      await act(async () => {
        pendingReview.resolve(textFileResult(firstFile, "const external = true;"));
        await pendingReview.promise;
      });

      expect(screen.queryByRole("dialog", { name: "Review latest file" })).toBeNull();
      expect(firstCodeViewItem()?.id).toBe(taskExecutionSelectedFileKey(secondFile));
    },
  );

  previewTest("clears dirty state when the draft returns to the saved baseline", async () => {
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    await waitFor(() => expect(firstCodeViewItem()?.edit).toBe(true));

    editFile("changed");
    await waitForDirtyFile();
    editFile("const first = true;");

    await waitForCleanFile();
    expect(readSaveAction()?.disabled).toBe(true);
    expect(writeTextFileMock).not.toHaveBeenCalled();
  });

  previewTest("suppresses duplicate Save input while one write is pending", async () => {
    const pendingWrite = Promise.withResolvers<WorkspaceTextFileWriteResult>();
    writeTextFileMock.mockImplementationOnce(() => pendingWrite.promise);
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    await waitFor(() => expect(firstCodeViewItem()?.edit).toBe(true));
    editFile("draft");
    await waitFor(() => expect(readSaveAction()).not.toBeNull());

    saveActionClick()();
    const pendingSaveEvent = await dispatchPreviewSaveShortcut("metaKey");

    await waitFor(() => expect(writeTextFileMock).toHaveBeenCalledTimes(1));
    expect(pendingSaveEvent.defaultPrevented).toBe(true);
    await waitFor(() =>
      expect(readSaveAction("Saving file")).toEqual({ disabled: true, busy: true }),
    );
    expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
    await act(async () => {
      pendingWrite.resolve(textFileWriteResult(firstFile, "draft", "revision-2"));
      await pendingWrite.promise;
    });
    await waitForCleanFile();
  });

  previewTest(
    "keeps pending Save feedback when the draft returns to the old baseline",
    async () => {
      const pendingWrite = Promise.withResolvers<WorkspaceTextFileWriteResult>();
      writeTextFileMock.mockImplementationOnce(() => pendingWrite.promise);
      render(renderPreview({ selectedFile: firstFile }));
      await screen.findByText("const first = true;");
      const item = firstCodeViewItem();
      expect(item.edit).toBe(true);
      editFile("draft");
      await runAsyncUiAction(saveActionClick());
      expect(writeTextFileMock).toHaveBeenCalledTimes(1);

      editFile("const first = true;");

      await waitFor(() =>
        expect(readSaveAction("Saving file")).toEqual({ disabled: true, busy: true }),
      );
      expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
      const duplicateSaveEvent = await dispatchPreviewSaveShortcut();
      expect(duplicateSaveEvent.defaultPrevented).toBe(true);
      expect(writeTextFileMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        latestQueryClient?.setQueryData(
          filesystemQueryKeys.textFile(TEST_RUNNER_ID, firstFile.rootPath, firstFile.relativePath),
          textFileResult(firstFile, "draft"),
        );
        await new Promise<void>((resolve) => notifyManager.schedule(resolve));
      });
      expect(screen.getByLabelText("Code editor").textContent).toBe("const first = true;");

      await act(async () => {
        pendingWrite.resolve(textFileWriteResult(firstFile, "draft", "revision-2"));
        await pendingWrite.promise;
      });

      await waitForDirtyFile();
      expect(readSaveAction()?.disabled).toBe(false);
    },
  );

  previewTest("clears pending Save feedback after a failed write at the old baseline", async () => {
    const pendingWrite = Promise.withResolvers<WorkspaceTextFileWriteResult>();
    writeTextFileMock.mockImplementationOnce(() => pendingWrite.promise);
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    await waitFor(() => expect(firstCodeViewItem()?.edit).toBe(true));
    editFile("draft");
    await waitFor(() => expect(readSaveAction()).not.toBeNull());
    saveActionClick()();
    await waitFor(() => expect(readSaveAction("Saving file")).not.toBeNull());

    editFile("const first = true;");
    expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();

    await act(async () => {
      pendingWrite.reject(new Error("Permission denied while saving this file."));
      await pendingWrite.promise.catch(() => undefined);
    });

    expect((await screen.findByRole("alert")).textContent).toContain("Permission denied");
    expect(screen.queryByRole("status", { name: "Unsaved changes" })).toBeNull();
    expect(readSaveAction("Saving file")).toBeNull();
    expect(readSaveAction()?.disabled).toBe(true);
  });

  previewTest("keeps text entered during Save dirty against the returned revision", async () => {
    const pendingWrite = Promise.withResolvers<WorkspaceTextFileWriteResult>();
    writeTextFileMock.mockImplementationOnce(() => pendingWrite.promise);
    render(renderPreview({ selectedFile: firstFile }));
    await screen.findByText("const first = true;");
    const item = firstCodeViewItem();
    expect(item.edit).toBe(true);
    editFile("first draft");
    await runAsyncUiAction(saveActionClick());
    expect(writeTextFileMock).toHaveBeenCalledTimes(1);

    editFile("newer draft");
    await act(async () => {
      pendingWrite.resolve(textFileWriteResult(firstFile, "first draft", "revision-2"));
      await pendingWrite.promise;
    });

    expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
    await runAsyncUiAction(saveActionClick());
    expect(writeTextFileMock).toHaveBeenCalledTimes(2);
    await waitForCleanFile();
    expect(writeTextFileMock.mock.calls[1]?.[0]).toMatchObject({
      contents: "newer draft",
      revision: "revision-2",
    });
  });

  previewTest("keeps the editor focused and its draft unsaved when the theme changes", async () => {
    const view = render(renderPreview({ selectedFile: firstFile }, "light"));
    await screen.findByText("const first = true;");
    const editor = screen.getByLabelText("Code editor");
    expect(editor.style.colorScheme).toBe("light");

    const item = firstCodeViewItem();
    await act(async () => {
      editor.focus();
      latestCodeViewProps?.onItemEditChange?.(item, { ...item.file, contents: "unsaved draft" });
    });
    expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
    await act(async () => view.rerender(renderPreview({ selectedFile: firstFile }, "dark")));

    expect(editor.style.colorScheme).toBe("dark");
    expect(document.activeElement).toBe(editor);
    expect(screen.getByRole("status", { name: "Unsaved changes" })).toBeTruthy();
    expect(readSaveAction()?.disabled).toBe(false);
    await runAsyncUiAction(saveActionClick());
    expect(writeTextFileMock).toHaveBeenCalledWith(
      expect.objectContaining({ contents: "unsaved draft" }),
    );
  });

  previewTest("keeps a focus request for the next file while the previous file shows", async () => {
    const onDone = mock(() => {});
    const view = render(renderPreview({ selectedFile: firstFile, focus: { request: 0, onDone } }));
    await screen.findByText("const first = true;");
    await waitFor(() => expect(firstCodeViewItem()?.edit).toBe(true));
    const editorOptions = latestCodeViewProps?.editorOptions;
    const firstEditor = createAttachedEditor(editorOptions);
    const focus = spyOn(firstEditor, "focus").mockImplementation(() => {});
    attachEditor(editorOptions, firstEditor);

    view.rerender(
      renderPreview({
        selectedFile: secondFile,
        focus: { request: 1, onDone },
      }),
    );
    await waitFor(() => expect(readTextFileMock).toHaveBeenCalledTimes(2));

    expect(screen.getByText("const first = true;")).toBeTruthy();
    expect(focus).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  previewTest("focuses the first visible line when the editor attaches", async () => {
    render(renderPreview({ selectedFile: firstFile, focus: { request: 1, onDone: () => {} } }));
    await screen.findByText("const first = true;");
    await waitFor(() => expect(firstCodeViewItem()?.edit).toBe(true));
    const editorOptions = latestCodeViewProps?.editorOptions;
    const attachedEditor = createAttachedEditor(editorOptions);
    const focus = spyOn(attachedEditor, "focus").mockImplementation(() => {});

    expect(editorOptions?.onAttach).toBeFunction();
    attachEditor(editorOptions, attachedEditor);
    expect(focus).toHaveBeenCalledWith({ lineNumber: "first-visible", preventScroll: true });
  });
});
