import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { ChatSettings } from "@openducktor/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { createChatSettingsFixture } from "@/test-utils/shared-test-fixtures";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import type { FileEditData } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { extractAllFileEditData } from "@openducktor/frontend-core/sessions/messages/file-edit-tool";
import { ToolPartSessionContext } from "@openducktor/frontend-core/sessions/messages/use-tool-part-details";
import { AgentOperationsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { QueryProvider } from "@/test-utils/query-provider";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

let AgentChatFileEditCard: typeof import("./agent-chat-file-edit-card").AgentChatFileEditCard;
let AgentChatSettingsProvider: typeof import("./agent-chat-settings-context").AgentChatSettingsProvider;
const pierreDiffViewerModule = await import("@/components/features/agents/pierre-diff-viewer");
const pierreFilePairModule =
  await import("@/components/features/agents/pierre-file-pair-diff-viewer");
type RestorableSpy = { mockRestore(): void };
let pierreViewerSpies: RestorableSpy[] = [];

const preloaderMock = mock((_props: { patch: string; filePath: string }) => null);

type DiffViewerMockProps = {
  patch: string;
  filePath: string;
  diffStyle?: string;
  diffIndicators?: string;
  heightMode?: string;
  lineOverflow?: string;
  hunkSeparators?: string;
};

const DiffViewerMock = ({
  diffIndicators,
  diffStyle,
  filePath,
  heightMode,
  hunkSeparators,
  lineOverflow,
  patch,
}: DiffViewerMockProps) => (
  <div
    data-testid="pierre-diff-viewer"
    data-diff-indicators={diffIndicators ?? ""}
    data-diff-style={diffStyle ?? ""}
    data-file-path={filePath}
    data-height-mode={heightMode ?? ""}
    data-hunk-separators={hunkSeparators ?? ""}
    data-line-overflow={lineOverflow ?? ""}
    data-patch={patch}
  >
    {filePath}
  </div>
);

const viewerMock = mock(DiffViewerMock);
const preloadedViewerMock = mock(DiffViewerMock);

const fileViewerMock = mock(
  ({
    content,
    filePath,
    heightMode,
  }: ComponentProps<typeof pierreDiffViewerModule.PierreFileViewer>): ReactElement => (
    <div
      data-testid="pierre-file-viewer"
      data-content={content}
      data-file-path={filePath}
      data-height-mode={heightMode ?? ""}
    >
      {content}
    </div>
  ),
);

const filePairViewerMock = mock(
  ({
    oldContent,
    newContent,
  }: ComponentProps<typeof pierreFilePairModule.PierreFilePairDiffViewer>) => (
    <div data-testid="pierre-file-pair-viewer">
      <span>{oldContent}</span>
      <span>{newContent}</span>
    </div>
  ),
);

const reactActEnvironmentGlobal: typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
} = globalThis;
const previousActEnvironmentValue = reactActEnvironmentGlobal.IS_REACT_ACT_ENVIRONMENT;

type DiffFileEditData = Extract<FileEditData, { kind: "diff" }>;
type ContentFileEditData = Extract<FileEditData, { kind: "content" }>;
type PathFileEditData = Extract<FileEditData, { kind: "path" }>;

const buildFileEditData = (overrides: Partial<DiffFileEditData> = {}): DiffFileEditData => ({
  kind: "diff",
  filePath: "src/example.ts",
  diff: "@@ -1 +1 @@\n-old\n+new\n",
  additions: 1,
  deletions: 1,
  ...overrides,
});

const buildContentFileEditData = (
  overrides: Partial<ContentFileEditData> = {},
): ContentFileEditData => ({
  kind: "content",
  filePath: "src/example.ts",
  content: "export const value = 1;\n",
  changeType: "modified",
  additions: 0,
  deletions: 0,
  ...overrides,
});

const buildPathFileEditData = (overrides: Partial<PathFileEditData> = {}): PathFileEditData => ({
  kind: "path",
  filePath: "src/no-diff.ts",
  additions: 0,
  deletions: 0,
  ...overrides,
});

const buildChatSettings = (
  expandFileDiffsByDefault: boolean,
  overrides: Partial<ChatSettings> = {},
): ChatSettings => createChatSettingsFixture({ expandFileDiffsByDefault, ...overrides });

const fileEditCardElement = (
  data: FileEditData,
  expandFileDiffsByDefault: boolean,
  chatOverrides: Partial<ChatSettings> = {},
): ReactElement => (
  <AgentChatSettingsProvider value={buildChatSettings(expandFileDiffsByDefault, chatOverrides)}>
    <AgentChatFileEditCard data={data} />
  </AgentChatSettingsProvider>
);

const renderFileEditCard = (
  data: FileEditData,
  expandFileDiffsByDefault: boolean,
  chatOverrides: Partial<ChatSettings> = {},
) => render(fileEditCardElement(data, expandFileDiffsByDefault, chatOverrides));

beforeEach(async () => {
  reactActEnvironmentGlobal.IS_REACT_ACT_ENVIRONMENT = true;

  pierreViewerSpies = [
    spyOn(pierreFilePairModule, "PierreFilePairDiffViewer").mockImplementation(
      Object.assign(filePairViewerMock, {
        $$typeof: pierreFilePairModule.PierreFilePairDiffViewer.$$typeof,
        type: filePairViewerMock,
      }),
    ),
    spyOn(pierreDiffViewerModule, "PierreDiffPreloader").mockImplementation(
      Object.assign(preloaderMock, {
        $$typeof: pierreDiffViewerModule.PierreDiffPreloader.$$typeof,
        type: preloaderMock,
      }),
    ),
    spyOn(pierreDiffViewerModule, "PierrePreloadedDiffViewer").mockImplementation(
      Object.assign(preloadedViewerMock, {
        $$typeof: pierreDiffViewerModule.PierrePreloadedDiffViewer.$$typeof,
        type: preloadedViewerMock,
      }),
    ),
    spyOn(pierreDiffViewerModule, "PierreDiffViewer").mockImplementation(
      Object.assign(viewerMock, {
        $$typeof: pierreDiffViewerModule.PierreDiffViewer.$$typeof,
        type: viewerMock,
      }),
    ),
    spyOn(pierreDiffViewerModule, "PierreFileViewer").mockImplementation(
      Object.assign(fileViewerMock, {
        $$typeof: pierreDiffViewerModule.PierreFileViewer.$$typeof,
        type: fileViewerMock,
      }),
    ),
  ];

  ({ AgentChatFileEditCard } = await import("./agent-chat-file-edit-card"));
  ({ AgentChatSettingsProvider } = await import("./agent-chat-settings-context"));
});

afterEach(() => {
  for (const pierreViewerSpy of pierreViewerSpies) pierreViewerSpy.mockRestore();
  pierreViewerSpies = [];
  cleanup();
  preloaderMock.mockClear();
  preloadedViewerMock.mockClear();
  viewerMock.mockClear();
  fileViewerMock.mockClear();
  filePairViewerMock.mockClear();
});

afterAll(() => {
  if (previousActEnvironmentValue === undefined) {
    delete reactActEnvironmentGlobal.IS_REACT_ACT_ENVIRONMENT;
  } else {
    reactActEnvironmentGlobal.IS_REACT_ACT_ENVIRONMENT = previousActEnvironmentValue;
  }
});

describe("AgentChatFileEditCard", () => {
  test.each(["pending", "completed"] as const)(
    "labels a %s Write input without an applied-change badge",
    (status) => {
      const data = extractAllFileEditData({
        kind: "tool",
        partId: "write-input",
        callId: "write-input",
        tool: "Write",
        toolType: "file_edit",
        status,
        input: { file_path: "src/example.ts", content: "export const value = 1;\n" },
      })[0]!;
      renderFileEditCard(data, false);
      expect(screen.queryByText(/^[MAD]$/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /example\.ts/i }));
      expect(screen.getByText("Write input")).toBeDefined();
      expect(screen.getByTestId("pierre-file-viewer").textContent).toBe(
        "export const value = 1;\n",
      );
    },
  );

  test("expands an SDK Edit fragment through Pierre's two-content viewer", () => {
    const data = extractAllFileEditData({
      kind: "tool",
      partId: "edit-fragment",
      callId: "edit-fragment",
      tool: "Edit",
      toolType: "file_edit",
      status: "completed",
      input: { file_path: "src/example.ts", old_string: "before", new_string: "after" },
    })[0]!;
    renderFileEditCard(data, false);
    expect(screen.queryByTestId("pierre-file-pair-viewer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /example\.ts/i }));
    expect(screen.getByText("Edit fragment")).toBeDefined();
    expect(screen.getByTestId("pierre-file-pair-viewer").textContent).toBe("beforeafter");
    expect(preloadedViewerMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /example\.ts/i }));
    expect(screen.queryByTestId("pierre-file-pair-viewer")).toBeNull();
  });

  test("does not mount the hidden diff preloader while collapsed", () => {
    renderFileEditCard(buildFileEditData(), false);

    expect(screen.queryByTestId("pierre-diff-preloader")).toBeNull();
    expect(screen.queryByTestId("pierre-diff-viewer")).toBeNull();
    expect(preloaderMock).not.toHaveBeenCalled();
    expect(preloadedViewerMock).not.toHaveBeenCalled();
    expect(viewerMock).not.toHaveBeenCalled();
  });

  test("renders the visible diff viewer immediately when diffs expand by default", () => {
    renderFileEditCard(buildFileEditData(), true);

    const viewer = screen.getByTestId("pierre-diff-viewer");
    expect(viewer.getAttribute("data-file-path")).toBe("src/example.ts");
    expect(viewer.getAttribute("data-patch")).toBe("@@ -1 +1 @@\n-old\n+new\n");
    expect(viewer.getAttribute("data-diff-style")).toBe("split");
    expect(viewer.getAttribute("data-diff-indicators")).toBe("bars");
    expect(viewer.getAttribute("data-height-mode")).toBe("full");
    expect(viewer.getAttribute("data-line-overflow")).toBe("wrap");
    expect(viewer.getAttribute("data-hunk-separators")).toBe("line-info");
    expect(viewer.parentElement).toBe(screen.getByTestId("agent-chat-file-edit-card"));
    expect(preloaderMock).not.toHaveBeenCalled();
    expect(preloadedViewerMock).toHaveBeenCalledTimes(1);
    expect(viewerMock).not.toHaveBeenCalled();
    expect(fileViewerMock).not.toHaveBeenCalled();
  });

  test("renders the visible diff viewer after expansion with default chat diff settings", () => {
    renderFileEditCard(buildFileEditData(), false);

    fireEvent.click(screen.getByRole("button", { name: /example\.ts/i }));

    const viewer = screen.getByTestId("pierre-diff-viewer");
    expect(viewer.getAttribute("data-file-path")).toBe("src/example.ts");
    expect(viewer.getAttribute("data-patch")).toBe("@@ -1 +1 @@\n-old\n+new\n");
    expect(viewer.getAttribute("data-diff-style")).toBe("split");
    expect(viewer.getAttribute("data-diff-indicators")).toBe("bars");
    expect(viewer.getAttribute("data-height-mode")).toBe("full");
    expect(viewer.getAttribute("data-line-overflow")).toBe("wrap");
    expect(viewer.getAttribute("data-hunk-separators")).toBe("line-info");
    expect(preloaderMock).not.toHaveBeenCalled();
    expect(preloadedViewerMock).toHaveBeenCalledTimes(1);
    expect(viewerMock).not.toHaveBeenCalled();
  });

  test("passes explicit chat diff display settings to expanded transcript diffs", () => {
    renderFileEditCard(buildFileEditData(), true, {
      diffStyle: "unified",
      diffIndicators: "none",
      diffHeight: "scroll",
      lineOverflow: "scroll",
      hunkSeparators: "simple",
    });

    const viewer = screen.getByTestId("pierre-diff-viewer");
    expect(viewer.getAttribute("data-diff-style")).toBe("unified");
    expect(viewer.getAttribute("data-diff-indicators")).toBe("none");
    expect(viewer.getAttribute("data-height-mode")).toBe("scroll");
    expect(viewer.getAttribute("data-line-overflow")).toBe("scroll");
    expect(viewer.getAttribute("data-hunk-separators")).toBe("simple");
  });

  test("renders full file content without invoking the diff viewer", () => {
    const data = buildContentFileEditData({
      filePath: "src/AuthContext.test.tsx",
      content: "export const value = 1;\n",
    });
    const { rerender } = renderFileEditCard(data, true);

    expect(screen.getByText("export const value = 1;")).toBeDefined();
    expect(screen.getByTestId("pierre-file-viewer").getAttribute("data-file-path")).toBe(
      "src/AuthContext.test.tsx",
    );
    expect(screen.queryByTestId("pierre-diff-viewer")).toBeNull();
    expect(preloadedViewerMock).not.toHaveBeenCalled();
    expect(viewerMock).not.toHaveBeenCalled();
    expect(fileViewerMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("pierre-file-viewer").getAttribute("data-height-mode")).toBe("full");

    rerender(fileEditCardElement(data, true, { diffHeight: "scroll" }));

    expect(screen.getByTestId("pierre-file-viewer").getAttribute("data-height-mode")).toBe(
      "scroll",
    );
    expect(screen.getByTestId("pierre-file-viewer").getAttribute("data-content")).toBe(
      data.content,
    );
  });

  test("treats empty file content and empty Write input as expandable content", () => {
    const { unmount } = renderFileEditCard(
      buildContentFileEditData({
        content: "",
      }),
      true,
    );

    expect(screen.getByTestId("pierre-file-viewer").getAttribute("data-content")).toBe("");
    expect(screen.queryByTestId("pierre-diff-viewer")).toBeNull();
    expect(preloadedViewerMock).not.toHaveBeenCalled();
    expect(viewerMock).not.toHaveBeenCalled();
    unmount();

    const writeInput = extractAllFileEditData({
      kind: "tool",
      partId: "empty-write-input",
      callId: "empty-write-input",
      tool: "Write",
      toolType: "file_edit",
      status: "completed",
      input: { file_path: "src/empty.ts", content: "" },
    })[0]!;
    renderFileEditCard(writeInput, false);

    const button = screen.getByRole("button", { name: /empty\.ts/i });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Write input")).toBeDefined();
    expect(screen.getByTestId("pierre-file-viewer").getAttribute("data-content")).toBe("");
  });

  test("uses full-file content change type for the status badge", () => {
    renderFileEditCard(
      buildContentFileEditData({
        changeType: "deleted",
      }),
      true,
    );

    expect(screen.getByText("D")).toBeDefined();
  });

  test.each([
    { type: "modified", additions: 8, deletions: 0, badge: "M" },
    { type: "modified", additions: 0, deletions: 8, badge: "M" },
    { type: "added", additions: 0, deletions: 0, badge: "A" },
    { type: "deleted", additions: 0, deletions: 0, badge: "D" },
  ])(
    "keeps native $type status with +$additions/-$deletions",
    ({ type, additions, deletions, badge }) => {
      const data = extractAllFileEditData({
        kind: "tool",
        partId: "part-file",
        callId: "call-file",
        tool: "edit",
        toolType: "file_edit",
        status: "completed",
        fileDiffs: [
          {
            file: "src/example.ts",
            type,
            additions,
            deletions,
            diff: type === "modified" ? "@@ -1 +1 @@\n-old\n+new\n" : "",
          },
        ],
      })[0]!;

      renderFileEditCard(data, false);

      expect(screen.getByText(badge)).toBeDefined();
    },
  );

  test("collapses an expanded diff card without changing metadata", () => {
    renderFileEditCard(buildFileEditData(), true);

    expect(screen.getByTestId("pierre-diff-viewer")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /example\.ts/i }));

    expect(screen.getByRole("button", { name: /example\.ts/i })).toBeDefined();
    expect(screen.queryByTestId("pierre-diff-viewer")).toBeNull();
  });

  test("syncs default expansion changes until the user toggles the card", async () => {
    const data = buildFileEditData();
    const { rerender } = renderFileEditCard(data, true);

    expect(screen.getByTestId("pierre-diff-viewer")).toBeDefined();

    rerender(fileEditCardElement(data, false));

    await waitFor(() => {
      expect(screen.queryByTestId("pierre-diff-viewer")).toBeNull();
    });
  });

  test("updates an already expanded diff card when chat diff settings change", () => {
    const data = buildFileEditData();
    const { rerender } = renderFileEditCard(data, true);

    expect(screen.getByTestId("pierre-diff-viewer").getAttribute("data-height-mode")).toBe("full");

    rerender(
      fileEditCardElement(data, true, {
        diffStyle: "unified",
        diffIndicators: "classic",
        diffHeight: "scroll",
        lineOverflow: "scroll",
        hunkSeparators: "metadata",
      }),
    );

    const viewer = screen.getByTestId("pierre-diff-viewer");
    expect(viewer.getAttribute("data-diff-style")).toBe("unified");
    expect(viewer.getAttribute("data-diff-indicators")).toBe("classic");
    expect(viewer.getAttribute("data-height-mode")).toBe("scroll");
    expect(viewer.getAttribute("data-line-overflow")).toBe("scroll");
    expect(viewer.getAttribute("data-hunk-separators")).toBe("metadata");
  });

  test("keeps the user's manual collapsed state when defaults change", () => {
    const data = buildFileEditData();
    const { rerender } = renderFileEditCard(data, true);

    fireEvent.click(screen.getByRole("button", { name: /example\.ts/i }));
    rerender(fileEditCardElement(data, false));
    rerender(fileEditCardElement(data, true));

    expect(screen.queryByTestId("pierre-diff-viewer")).toBeNull();
  });

  test.each([true, false])(
    "keeps no-diff cards on the metadata-only path when expandFileDiffsByDefault is %p",
    (expandFileDiffsByDefault) => {
      renderFileEditCard(
        buildPathFileEditData({
          filePath: "src/no-diff.ts",
        }),
        expandFileDiffsByDefault,
      );

      expect(screen.getByRole("button", { name: /no-diff\.ts/i })).toBeDefined();
      expect(screen.queryByTestId("pierre-diff-preloader")).toBeNull();
      expect(screen.queryByTestId("pierre-diff-viewer")).toBeNull();
      expect(preloaderMock).not.toHaveBeenCalled();
      expect(preloadedViewerMock).not.toHaveBeenCalled();
      expect(viewerMock).not.toHaveBeenCalled();
      expect(fileViewerMock).not.toHaveBeenCalled();
    },
  );

  test("honors expandFileDiffsByDefault for deferred compact file edits by fetching the full tool part", async () => {
    const deferredMeta: ToolMeta = {
      kind: "tool",
      partId: "part-deferred",
      callId: "call-deferred",
      tool: "edit",
      toolType: "file_edit",
      status: "completed",
      fileDiffs: [
        { file: "/repo/src/example.ts", type: "modified", additions: 1, deletions: 1, diff: "" },
      ],
      detailsOmitted: { output: true },
    };
    const data = extractAllFileEditData(deferredMeta, "/repo")[0]!;
    const readSessionToolPart = mock(async () => ({
      kind: "tool" as const,
      messageId: "m-1",
      partId: "part-deferred",
      callId: "call-deferred",
      tool: "edit",
      toolType: "file_edit" as const,
      status: "completed" as const,
      fileDiffs: [
        {
          file: "/repo/src/example.ts",
          type: "modified" as const,
          additions: 1,
          deletions: 1,
          diff: "@@ -1 +1 @@\n-old\n+new\n",
        },
      ],
    }));

    render(
      <QueryProvider>
        <AgentOperationsContext.Provider
          value={createAgentOperationsFixture({ readSessionToolPart })}
        >
          <ToolPartSessionContext
            value={{
              runnerId: TEST_RUNNER_ID,
              workspaceId: "ws-1",
              runtimeKind: "opencode",
              workingDirectory: "/repo",
              externalSessionId: "session-1",
              sessionScope: null,
            }}
          >
            <AgentChatSettingsProvider value={buildChatSettings(true)}>
              <AgentChatFileEditCard
                data={data}
                deferredMeta={deferredMeta}
                workingDirectory="/repo"
              />
            </AgentChatSettingsProvider>
          </ToolPartSessionContext>
        </AgentOperationsContext.Provider>
      </QueryProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("pierre-diff-viewer")).toBeDefined());
    expect(readSessionToolPart).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("pierre-diff-viewer").getAttribute("data-patch")).toBe(
      "@@ -1 +1 @@\n-old\n+new\n",
    );
  });

  test("shows unavailable notice instead of another file's diff when a deferred tool part lacks the requested file", async () => {
    const deferredMeta: ToolMeta = {
      kind: "tool",
      partId: "part-multi",
      callId: "call-multi",
      tool: "apply_patch",
      toolType: "file_edit",
      status: "completed",
      fileDiffs: [
        { file: "/repo/src/first.ts", type: "modified", additions: 1, deletions: 0, diff: "" },
        { file: "/repo/src/second.ts", type: "modified", additions: 2, deletions: 1, diff: "" },
      ],
      detailsOmitted: { output: true },
    };
    const secondCardData = extractAllFileEditData(deferredMeta, "/repo")[1]!;
    const readSessionToolPart = mock(async () => ({
      kind: "tool" as const,
      messageId: "m-1",
      partId: "part-multi",
      callId: "call-multi",
      tool: "apply_patch",
      toolType: "file_edit" as const,
      status: "completed" as const,
      fileDiffs: [
        {
          file: "/repo/src/first.ts",
          type: "modified" as const,
          additions: 1,
          deletions: 0,
          diff: "@@ -1 +1 @@\n-first-old\n+first-new\n",
        },
      ],
    }));

    render(
      <QueryProvider>
        <AgentOperationsContext.Provider
          value={createAgentOperationsFixture({ readSessionToolPart })}
        >
          <ToolPartSessionContext
            value={{
              runnerId: TEST_RUNNER_ID,
              workspaceId: "ws-1",
              runtimeKind: "opencode",
              workingDirectory: "/repo",
              externalSessionId: "session-1",
              sessionScope: null,
            }}
          >
            <AgentChatSettingsProvider value={buildChatSettings(true)}>
              <AgentChatFileEditCard
                data={secondCardData}
                deferredMeta={deferredMeta}
                workingDirectory="/repo"
              />
            </AgentChatSettingsProvider>
          </ToolPartSessionContext>
        </AgentOperationsContext.Provider>
      </QueryProvider>,
    );

    await waitFor(() => expect(screen.getByText(/File diff unavailable/i)).toBeDefined());
    expect(screen.queryByTestId("pierre-diff-viewer")).toBeNull();
  });

  test("keeps a deferred compact file edit collapsed until expanded when expandFileDiffsByDefault is false", async () => {
    const deferredMeta: ToolMeta = {
      kind: "tool",
      partId: "part-collapsed-deferred",
      callId: "call-collapsed-deferred",
      tool: "edit",
      toolType: "file_edit",
      status: "completed",
      fileDiffs: [
        { file: "/repo/src/app.ts", type: "modified", additions: 3, deletions: 1, diff: "" },
      ],
      detailsOmitted: { output: true },
    };
    const data = extractAllFileEditData(deferredMeta, "/repo")[0]!;
    const readSessionToolPart = mock(async () => ({
      kind: "tool" as const,
      messageId: "m-1",
      partId: "part-collapsed-deferred",
      callId: "call-collapsed-deferred",
      tool: "edit",
      toolType: "file_edit" as const,
      status: "completed" as const,
      fileDiffs: [
        {
          file: "/repo/src/app.ts",
          type: "modified" as const,
          additions: 3,
          deletions: 1,
          diff: "@@ -1 +1 @@\n-old\n+new\n",
        },
      ],
    }));

    render(
      <QueryProvider>
        <AgentOperationsContext.Provider
          value={createAgentOperationsFixture({ readSessionToolPart })}
        >
          <ToolPartSessionContext
            value={{
              runnerId: TEST_RUNNER_ID,
              workspaceId: "ws-1",
              runtimeKind: "opencode",
              workingDirectory: "/repo",
              externalSessionId: "session-1",
              sessionScope: null,
            }}
          >
            <AgentChatSettingsProvider value={buildChatSettings(false)}>
              <AgentChatFileEditCard
                data={data}
                deferredMeta={deferredMeta}
                workingDirectory="/repo"
              />
            </AgentChatSettingsProvider>
          </ToolPartSessionContext>
        </AgentOperationsContext.Provider>
      </QueryProvider>,
    );

    const button = screen.getByRole("button", { name: /app\.ts/i });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(readSessionToolPart).not.toHaveBeenCalled();

    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(screen.getByTestId("pierre-diff-viewer")).toBeDefined());
    expect(readSessionToolPart).toHaveBeenCalledTimes(1);
  });
});
