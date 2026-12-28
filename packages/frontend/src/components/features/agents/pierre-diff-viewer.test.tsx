import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { RenderDiffResult, RenderFileResult } from "@pierre/diffs";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Plus, Undo2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DiffPreloadQueue } from "./agent-studio-git-panel/diff-preload-queue";

import type { PierreHunkAction } from "./pierre-diff-viewer";
import type { PierreDiffViewerWorkerPool } from "./pierre-diff-viewer-react";

type CachedHighlight = ReturnType<PierreDiffViewerWorkerPool["getDiffResultCache"]>;
type CachedFileHighlight = ReturnType<PierreDiffViewerWorkerPool["getFileResultCache"]>;

const CACHED_DIFF_RESULT: RenderDiffResult = {
  result: {
    code: { additionLines: [], deletionLines: [] },
    themeStyles: "",
    baseThemeType: undefined,
  },
  options: {
    theme: "one-light",
    useTokenTransformer: false,
    tokenizeMaxLineLength: 0,
    lineDiffType: "none",
    maxLineDiffLength: 0,
  },
};

const CACHED_FILE_RESULT: RenderFileResult = {
  result: { code: [], themeStyles: "", baseThemeType: undefined },
  options: { theme: "one-light", useTokenTransformer: false, tokenizeMaxLineLength: 0 },
};

const createDefaultWorkerPoolMock = (): PierreDiffViewerWorkerPool => ({
  cleanUpTasks: mock(() => undefined),
  getDiffResultCache: mock(() => undefined),
  getFileResultCache: mock(() => undefined),
  highlightDiffAST: mock(() => undefined),
  highlightFileAST: mock(() => undefined),
  isWorkingPool: mock(() => false),
  primeDiffHighlightCache: mock(async () => {}),
  subscribeToStatChanges: mock(() => () => undefined),
});

let workerPoolMock: PierreDiffViewerWorkerPool | undefined;
let pierreFileMountCount = 0;
let pierreFileDiffMountCount = 0;
const actualPierreDiffsReact = await import("@pierre/diffs/react");
const actualPierreViewerReact = await import("./pierre-diff-viewer-react");
const actualThemeProvider = await import("@/components/layout/theme-provider");
const { PierreDiffPreloader, PierreDiffViewer, PierreFileViewer, PierrePreloadedDiffViewer } =
  await import("./pierre-diff-viewer");
const { buildPierreDiffSelection, getHunkActionAnnotations, getRenderableFileDiff } =
  await import("./pierre-diff-viewer-model");
let moduleSpies: Array<{ mockRestore: () => void }> = [];

const OMITTED_SELECTED_LINES_LABEL = "__omitted__";
const mockedGutterSelection = {
  start: 2,
  end: 3,
  side: "additions" as const,
  endSide: "additions" as const,
};
const selectionPatch = [
  "diff --git a/src/app.ts b/src/app.ts",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,4 +1,5 @@",
  " one",
  "-two",
  "+two updated",
  "+two extra",
  " three",
  " four",
  "",
].join("\n");
const twoHunkPatch = [
  "diff --git a/src/app.ts b/src/app.ts",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,3 +1,3 @@",
  "-one",
  "+one updated",
  " two",
  " three",
  "@@ -8,3 +8,4 @@",
  " eight",
  "-nine",
  "+nine updated",
  "+ten added",
  " eleven",
  "",
].join("\n");

beforeEach(() => {
  pierreFileMountCount = 0;
  pierreFileDiffMountCount = 0;
  moduleSpies = [
    spyOn(actualPierreDiffsReact, "File").mockImplementation(
      (props: {
        file: { name: string; contents: string; cacheKey?: string };
        options?: {
          disableFileHeader?: boolean;
          overflow?: string;
          themeType?: string;
          tokenizeMaxLength?: number;
        };
      }) => {
        const [mountId] = useState(() => {
          pierreFileMountCount += 1;
          return pierreFileMountCount;
        });
        return (
          <div
            data-testid="pierre-file"
            data-cache-key={props.file.cacheKey ?? ""}
            data-disable-file-header={String(props.options?.disableFileHeader ?? "")}
            data-file-contents={props.file.contents}
            data-file-name={props.file.name}
            data-mount-id={String(mountId)}
            data-overflow={String(props.options?.overflow ?? "")}
            data-theme-type={String(props.options?.themeType ?? "")}
            data-tokenize-max-length={String(props.options?.tokenizeMaxLength ?? "")}
          />
        );
      },
    ),
    spyOn(actualPierreDiffsReact, "FileDiff").mockImplementation(
      <LAnnotation, Caret>(
        props: Parameters<typeof actualPierreDiffsReact.FileDiff<LAnnotation, Caret>>[0],
      ) => {
        const { options } = props;
        const [mountId] = useState(() => {
          pierreFileDiffMountCount += 1;
          return pierreFileDiffMountCount;
        });
        const selectedLinesText = Object.hasOwn(props, "selectedLines")
          ? JSON.stringify(props.selectedLines)
          : OMITTED_SELECTED_LINES_LABEL;
        return (
          <div
            data-testid="pierre-file-diff"
            data-mount-id={String(mountId)}
            data-diff-indicators={String(options?.diffIndicators ?? "")}
            data-diff-style={String(options?.diffStyle ?? "")}
            data-hunk-separators={String(options?.hunkSeparators ?? "")}
            data-line-diff-type={String(options?.lineDiffType ?? "")}
            data-overflow={String(options?.overflow ?? "")}
            data-tokenize-max-length={String(options?.tokenizeMaxLength ?? "")}
          >
            <output data-testid="pierre-selected-lines">{selectedLinesText}</output>
            <button
              type="button"
              data-testid="pierre-selection-start"
              onClick={() => options?.onLineSelectionStart?.(mockedGutterSelection)}
            >
              Selection start
            </button>
            <button
              type="button"
              data-testid="pierre-selection-change"
              onClick={() => options?.onLineSelectionChange?.(mockedGutterSelection)}
            >
              Selection change
            </button>
            <button
              type="button"
              data-testid="pierre-gutter-utility"
              onClick={() => options?.onGutterUtilityClick?.(mockedGutterSelection)}
            >
              Gutter utility
            </button>
            {props.lineAnnotations?.map((annotation) => (
              <div
                key={`${annotation.side}:${annotation.lineNumber}`}
                data-testid="pierre-line-annotation"
              >
                {props.renderAnnotation?.(annotation, props.fileDiff)}
              </div>
            ))}
          </div>
        );
      },
    ),
    spyOn(actualPierreDiffsReact, "Virtualizer").mockImplementation(({ children }) => (
      <>{children}</>
    )),
    spyOn(actualPierreViewerReact, "useWorkerPool").mockImplementation(() => workerPoolMock),
    spyOn(actualThemeProvider, "useTheme").mockImplementation(() => ({
      theme: "light",
      appearance: "light",
      themePreference: "light",
      setThemePreference: () => undefined,
    })),
  ];
});

afterEach(() => {
  cleanup();
  workerPoolMock = undefined;
  for (const moduleSpy of moduleSpies) {
    moduleSpy.mockRestore();
  }
  moduleSpies = [];
});

describe("PierreDiffViewer", () => {
  test("keeps a cold diff hidden behind a skeleton until highlighting finishes", async () => {
    let cachedHighlight: CachedHighlight;
    let notifyStatsChanged: (() => void) | undefined;
    const getDiffResultCache = mock(() => cachedHighlight);
    const primeDiffHighlightCache = mock();
    const highlightDiffAST = mock();
    const cleanUpTasks = mock();
    const unsubscribeFromStats = mock();
    const subscribeToStatChanges = mock((callback: () => void) => {
      notifyStatsChanged = callback;
      return unsubscribeFromStats;
    });
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      cleanUpTasks,
      getDiffResultCache,
      highlightDiffAST,
      isWorkingPool: mock(() => true),
      primeDiffHighlightCache,
      subscribeToStatChanges,
    };

    render(<PierrePreloadedDiffViewer patch={selectionPatch} filePath="src/app.ts" />);

    expect(screen.queryByTestId("pierre-file-diff")).toBeNull();
    expect(screen.getByTestId("pierre-diff-highlight-skeleton")).not.toBeNull();
    expect(highlightDiffAST).toHaveBeenCalledTimes(1);
    expect(primeDiffHighlightCache).not.toHaveBeenCalled();

    cachedHighlight = CACHED_DIFF_RESULT;
    const [observer] = highlightDiffAST.mock.calls[0] ?? [];
    observer?.onHighlightSuccess();
    act(() => notifyStatsChanged?.());

    await waitFor(
      () => {
        expect(screen.getByTestId("pierre-file-diff").getAttribute("data-mount-id")).toBe("1");
        expect(screen.queryByTestId("pierre-diff-highlight-skeleton")).toBeNull();
      },
      { timeout: 1000 },
    );
    expect(cleanUpTasks).toHaveBeenCalledWith(observer);
    expect(unsubscribeFromStats).toHaveBeenCalledTimes(1);
    expect(getDiffResultCache.mock.calls.length).toBeGreaterThan(1);
  });

  test("shows an actionable error when diff highlighting fails", async () => {
    const highlightDiffAST = mock();
    const cleanUpTasks = mock();
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      cleanUpTasks,
      highlightDiffAST,
      isWorkingPool: mock(() => true),
    };

    render(<PierrePreloadedDiffViewer patch={selectionPatch} filePath="src/app.ts" />);

    const [observer] = highlightDiffAST.mock.calls[0] ?? [];
    act(() => observer?.onHighlightError(new Error("worker failed")));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "Syntax highlighting failed for src/app.ts",
      );
    });
    expect(screen.queryByTestId("pierre-diff-highlight-skeleton")).toBeNull();
    expect(screen.queryByTestId("pierre-file-diff")).toBeNull();
    expect(cleanUpTasks).toHaveBeenCalledWith(observer);
  });

  test("renders a warm cached diff immediately without subscribing", () => {
    const subscribeToStatChanges = mock(() => () => undefined);
    const primeDiffHighlightCache = mock();
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      getDiffResultCache: mock(() => CACHED_DIFF_RESULT),
      isWorkingPool: mock(() => true),
      primeDiffHighlightCache,
      subscribeToStatChanges,
    };

    render(<PierrePreloadedDiffViewer patch={selectionPatch} filePath="src/app.ts" />);

    expect(screen.getByTestId("pierre-file-diff").closest(".invisible")).toBeNull();
    expect(screen.queryByTestId("pierre-diff-highlight-skeleton")).toBeNull();
    expect(subscribeToStatChanges).not.toHaveBeenCalled();
    expect(primeDiffHighlightCache).not.toHaveBeenCalled();
  });

  test("renders oversized diffs as terminal plain content without entering loading", () => {
    const subscribeToStatChanges = mock(() => () => undefined);
    const primeDiffHighlightCache = mock();
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      isWorkingPool: mock(() => true),
      primeDiffHighlightCache,
      subscribeToStatChanges,
    };
    const addedLines = Array.from({ length: 1001 }, (_, index) => `+value ${index}`);
    const oversizedPatch = [
      "diff --git a/src/generated.ts b/src/generated.ts",
      "--- /dev/null",
      "+++ b/src/generated.ts",
      "@@ -0,0 +1,1001 @@",
      ...addedLines,
      "",
    ].join("\n");

    render(<PierrePreloadedDiffViewer patch={oversizedPatch} filePath="src/generated.ts" />);

    expect(screen.queryByTestId("pierre-diff-highlight-skeleton")).toBeNull();
    expect(screen.getByTestId("pierre-file-diff").closest(".invisible")).toBeNull();
    expect(subscribeToStatChanges).not.toHaveBeenCalled();
    expect(primeDiffHighlightCache).not.toHaveBeenCalled();
  });

  test("renders plain-text diffs immediately without a worker pool", () => {
    render(<PierrePreloadedDiffViewer patch={selectionPatch} filePath="notes.txt" />);

    expect(screen.getByTestId("pierre-file-diff").closest(".invisible")).toBeNull();
    expect(screen.queryByTestId("pierre-diff-highlight-skeleton")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("shows an actionable error when diff highlighting is unavailable", () => {
    const subscribeToStatChanges = mock(() => () => undefined);
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      isWorkingPool: mock(() => false),
      subscribeToStatChanges,
    };

    render(<PierrePreloadedDiffViewer patch={selectionPatch} filePath="src/app.ts" />);

    expect(screen.getByRole("alert").textContent).toContain(
      "Syntax highlighting is unavailable for src/app.ts",
    );
    expect(screen.queryByTestId("pierre-diff-highlight-skeleton")).toBeNull();
    expect(screen.queryByTestId("pierre-file-diff")).toBeNull();
    expect(subscribeToStatChanges).not.toHaveBeenCalled();
  });

  test("preloads one file at a time and advances past skipped, cached, and failed files", async () => {
    const first = Promise.withResolvers<void>();
    const failed = Promise.withResolvers<void>();
    const last = Promise.withResolvers<void>();
    const pendingByFile = new Map([
      ["first.ts", first],
      ["failed.ts", failed],
      ["last.ts", last],
    ]);
    const primeDiffHighlightCache = mock<PierreDiffViewerWorkerPool["primeDiffHighlightCache"]>(
      async (diff) => {
        const pending = pendingByFile.get(diff.name);
        if (!pending) throw new Error(`Unexpected preload of ${diff.name}`);
        await pending.promise;
      },
    );
    const reportError = spyOn(toast, "error").mockImplementation(() => "preload-error");
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      isWorkingPool: mock(() => true),
      getDiffResultCache: mock((diff) =>
        diff.name === "cached.ts" ? CACHED_DIFF_RESULT : undefined,
      ),
      primeDiffHighlightCache,
    };
    const fileDiff = (file: string, patch?: string) => ({
      file,
      diff:
        patch ??
        [
          `diff --git a/${file} b/${file}`,
          `--- a/${file}`,
          `+++ b/${file}`,
          "@@ -1 +1 @@",
          "-old",
          "+new",
          "",
        ].join("\n"),
      type: "modified" as const,
      additions: 1,
      deletions: 1,
    });
    try {
      render(
        <DiffPreloadQueue
          fileDiffs={[
            fileDiff("invalid.ts", "not a patch"),
            fileDiff("notes.txt"),
            fileDiff("cached.ts"),
            fileDiff("first.ts"),
            fileDiff("failed.ts"),
            fileDiff("last.ts"),
          ]}
          expandedFiles={new Set()}
        />,
      );
      expect(primeDiffHighlightCache.mock.calls.map(([diff]) => diff.name)).toEqual(["first.ts"]);

      await act(async () => first.resolve());
      expect(primeDiffHighlightCache.mock.calls.map(([diff]) => diff.name)).toEqual([
        "first.ts",
        "failed.ts",
      ]);

      await act(async () => failed.reject(new Error("Worker failed")));
      expect(primeDiffHighlightCache.mock.calls.map(([diff]) => diff.name)).toEqual([
        "first.ts",
        "failed.ts",
        "last.ts",
      ]);

      await act(async () => last.resolve());
      expect(primeDiffHighlightCache).toHaveBeenCalledTimes(3);
      expect(reportError).toHaveBeenCalledTimes(1);
    } finally {
      reportError.mockRestore();
    }
  });

  test("does not preload a diff whose context exceeds the highlight line limit", () => {
    const patch = [
      "--- a/src/context.ts",
      "+++ b/src/context.ts",
      "@@ -1,1001 +1,1001 @@",
      ...Array(1000).fill(" context"),
      "-old",
      "+new",
      "",
    ].join("\n");
    const primeDiffHighlightCache = mock<PierreDiffViewerWorkerPool["primeDiffHighlightCache"]>(
      async () => {},
    );
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      isWorkingPool: mock(() => true),
      primeDiffHighlightCache,
    };

    render(<PierreDiffPreloader patch={patch} filePath="src/context.ts" />);

    expect(primeDiffHighlightCache).not.toHaveBeenCalled();
  });

  test("does not advance or report a late preload failure after its view closes", async () => {
    const onComplete = mock();
    const pending = Promise.withResolvers<void>();
    const reportError = spyOn(toast, "error").mockImplementation(() => "preload-error");
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      isWorkingPool: mock(() => true),
      primeDiffHighlightCache: mock(() => pending.promise),
    };
    try {
      const view = render(
        <PierreDiffPreloader
          patch={selectionPatch}
          filePath="src/app.ts"
          onComplete={onComplete}
        />,
      );
      view.unmount();
      await act(async () => {
        pending.reject(new Error("Worker pool terminated"));
        await Promise.resolve();
      });
      expect(reportError).not.toHaveBeenCalled();
      expect(onComplete).not.toHaveBeenCalled();
    } finally {
      reportError.mockRestore();
    }
  });

  test("reports a failed diff preload while its view is open", async () => {
    const pending = Promise.withResolvers<void>();
    const reportError = spyOn(toast, "error").mockImplementation(() => "preload-error");
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      isWorkingPool: mock(() => true),
      primeDiffHighlightCache: mock(() => pending.promise),
    };
    try {
      render(<PierreDiffPreloader patch={selectionPatch} filePath="src/app.ts" />);
      await act(async () => {
        pending.reject(new Error("Worker failed"));
        await Promise.resolve();
      });
      expect(reportError).toHaveBeenCalledWith("Could not prepare syntax highlighting", {
        description: "src/app.ts: Worker failed. Open the diff to try again.",
      });
    } finally {
      reportError.mockRestore();
    }
  });

  test("skips preloading when the worker pool is unavailable", async () => {
    const getDiffResultCache = mock(() => undefined);
    const primeDiffHighlightCache = mock();
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      getDiffResultCache,
      isWorkingPool: mock(() => false),
      primeDiffHighlightCache,
    };

    render(<PierreDiffPreloader patch={selectionPatch} filePath="src/app.ts" />);

    await waitFor(() => {
      expect(workerPoolMock?.isWorkingPool).toHaveBeenCalledTimes(1);
    });
    expect(getDiffResultCache).not.toHaveBeenCalled();
    expect(primeDiffHighlightCache).not.toHaveBeenCalled();
  });

  test("keeps controlled selected lines in sync while dragging from the gutter utility", () => {
    render(
      <PierreDiffViewer
        patch={selectionPatch}
        filePath="src/app.ts"
        enableLineSelection
        enableGutterUtility
        selectedLines={null}
        onLineSelectionEnd={mock()}
      />,
    );

    expect(screen.getByTestId("pierre-selected-lines").textContent).toBe("null");

    fireEvent.click(screen.getByTestId("pierre-selection-start"));

    expect(screen.getByTestId("pierre-selected-lines").textContent).toBe(
      JSON.stringify(mockedGutterSelection),
    );
  });

  test("leaves selected lines uncontrolled when the caller omits selectedLines", () => {
    render(
      <PierreDiffViewer
        patch={selectionPatch}
        filePath="src/app.ts"
        enableLineSelection
        onLineSelectionEnd={mock()}
      />,
    );

    expect(screen.getByTestId("pierre-selected-lines").textContent).toBe(
      OMITTED_SELECTED_LINES_LABEL,
    );

    fireEvent.click(screen.getByTestId("pierre-selection-change"));

    expect(screen.getByTestId("pierre-selected-lines").textContent).toBe(
      OMITTED_SELECTED_LINES_LABEL,
    );
  });

  test("does not mirror controlled selected lines without a completion handler", () => {
    render(
      <PierreDiffViewer
        patch={selectionPatch}
        filePath="src/app.ts"
        enableLineSelection
        selectedLines={null}
      />,
    );

    expect(screen.getByTestId("pierre-selected-lines").textContent).toBe("null");

    fireEvent.click(screen.getByTestId("pierre-selection-start"));

    expect(screen.getByTestId("pierre-selected-lines").textContent).toBe("null");
  });

  test("opens inline comment selection from the gutter utility", () => {
    const onLineSelectionEnd = mock();

    render(
      <PierreDiffViewer
        patch={selectionPatch}
        filePath="src/app.ts"
        enableGutterUtility
        onLineSelectionEnd={onLineSelectionEnd}
      />,
    );

    fireEvent.click(screen.getByTestId("pierre-gutter-utility"));

    expect(onLineSelectionEnd).toHaveBeenCalledWith({
      selectedLines: mockedGutterSelection,
      side: "new",
      startLine: 2,
      endLine: 3,
      codeContext: [
        { lineNumber: 1, text: "one", isSelected: false },
        { lineNumber: 2, text: "two updated", isSelected: true },
        { lineNumber: 3, text: "two extra", isSelected: true },
        { lineNumber: 4, text: "three", isSelected: false },
        { lineNumber: 5, text: "four", isSelected: false },
      ],
      language: "typescript",
    });
  });

  test("forwards default diff rendering options and keeps the capped scroll container", () => {
    render(<PierreDiffViewer patch={selectionPatch} filePath="src/app.ts" />);

    const diff = screen.getByTestId("pierre-file-diff");
    expect(diff.getAttribute("data-diff-style")).toBe("split");
    expect(diff.getAttribute("data-diff-indicators")).toBe("bars");
    expect(diff.getAttribute("data-hunk-separators")).toBe("line-info");
    expect(diff.getAttribute("data-line-diff-type")).toBe("word-alt");
    expect(diff.getAttribute("data-overflow")).toBe("wrap");
    expect(diff.getAttribute("data-tokenize-max-length")).toBe("1000");
    expect(diff.parentElement?.className).toContain("max-h-[min(50vh,32rem)]");
    expect(diff.parentElement?.className).toContain("overflow-auto");
  });

  test("forwards explicit diff rendering options and supports full-height parsed diffs", () => {
    render(
      <PierreDiffViewer
        patch={selectionPatch}
        filePath="src/app.ts"
        diffStyle="unified"
        diffIndicators="classic"
        hunkSeparators="metadata"
        lineOverflow="scroll"
        heightMode="full"
      />,
    );

    const diff = screen.getByTestId("pierre-file-diff");
    expect(diff.getAttribute("data-diff-style")).toBe("unified");
    expect(diff.getAttribute("data-diff-indicators")).toBe("classic");
    expect(diff.getAttribute("data-hunk-separators")).toBe("metadata");
    expect(diff.getAttribute("data-line-diff-type")).toBe("none");
    expect(diff.getAttribute("data-overflow")).toBe("scroll");
    expect(diff.parentElement?.className).not.toContain("max-h-[min(50vh,32rem)]");
    expect(diff.parentElement?.className).not.toContain("overflow-auto");
  });

  test("renders the actions of each chunk and names why they are unavailable", () => {
    const stage = mock((_hunkIndex: number) => {});
    const discard = mock((_hunkIndex: number) => {});
    const hunkActions: PierreHunkAction[] = [
      { id: "stage", label: "Stage", icon: Plus, onSelect: stage },
      { id: "discard", label: "Discard", icon: Undo2, variant: "destructive", onSelect: discard },
    ];
    const view = render(
      <PierreDiffViewer patch={twoHunkPatch} filePath="src/app.ts" hunkActions={hunkActions} />,
    );

    expect(screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual([
      "Chunk 1 actions",
      "Chunk 2 actions",
    ]);
    const secondChunk = within(screen.getByRole("group", { name: "Chunk 2 actions" }));
    const discardButton = secondChunk.getByRole("button", {
      name: "Discard chunk 2 in src/app.ts",
    });
    expect(discardButton.getAttribute("data-testid")).toBe("agent-studio-git-hunk-discard-button");
    expect(discardButton.getAttribute("data-variant")).toBe("destructive");
    expect(discardButton.getAttribute("title")).toBe("Discard in src/app.ts");
    expect(secondChunk.getByTestId("agent-studio-git-hunk-stage-button").textContent).toBe("Stage");
    fireEvent.click(discardButton);
    expect(discard.mock.calls).toEqual([[1]]);
    expect(stage).not.toHaveBeenCalled();

    view.rerender(
      <PierreDiffViewer
        patch={twoHunkPatch}
        filePath="src/app.ts"
        hunkActions={hunkActions}
        hunkActionsDisabledReason="Resolve the merge conflict first."
      />,
    );
    const actionButtons = screen
      .getAllByRole("group")
      .flatMap((group) => within(group).getAllByRole("button"));
    expect(actionButtons).toHaveLength(4);
    for (const button of actionButtons) {
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(button.getAttribute("title")).toBe("Resolve the merge conflict first.");
    }
    fireEvent.click(
      within(screen.getByRole("group", { name: "Chunk 1 actions" })).getByRole("button", {
        name: "Stage chunk 1 in src/app.ts",
      }),
    );
    expect(stage).not.toHaveBeenCalled();

    view.rerender(<PierreDiffViewer patch={twoHunkPatch} filePath="src/app.ts" />);
    expect(screen.queryAllByRole("group")).toEqual([]);
  });

  test("renders cached file content immediately with a worker cache key", () => {
    const subscribeToStatChanges = mock(() => () => undefined);
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      getFileResultCache: mock(() => CACHED_FILE_RESULT),
      isWorkingPool: mock(() => true),
      subscribeToStatChanges,
    };
    const { rerender } = render(
      <PierreFileViewer filePath="src/AuthContext.test.tsx" content="export const value = 1;" />,
    );

    const file = screen.getByTestId("pierre-file");
    expect(file.getAttribute("data-file-name")).toBe("src/AuthContext.test.tsx");
    expect(file.getAttribute("data-file-contents")).toBe("export const value = 1;");
    expect(file.getAttribute("data-cache-key")).toContain("src/AuthContext.test.tsx:");
    expect(file.getAttribute("data-disable-file-header")).toBe("true");
    expect(file.getAttribute("data-overflow")).toBe("wrap");
    expect(file.getAttribute("data-theme-type")).toBe("light");
    expect(file.getAttribute("data-tokenize-max-length")).toBe("1000");
    expect(screen.queryByTestId("pierre-file-highlight-skeleton")).toBeNull();
    expect(subscribeToStatChanges).not.toHaveBeenCalled();
    expect(file.parentElement?.parentElement?.parentElement?.className).toContain(
      "max-h-[min(50vh,32rem)]",
    );

    const firstCacheKey = file.getAttribute("data-cache-key");
    rerender(
      <PierreFileViewer filePath="src/AuthContext.test.tsx" content="export const value = 2;" />,
    );

    expect(screen.getByTestId("pierre-file").getAttribute("data-cache-key")).not.toBe(
      firstCacheKey,
    );
  });

  test("keeps cold file content hidden behind a skeleton until highlighting finishes", async () => {
    let cachedHighlight: CachedFileHighlight;
    let notifyStatsChanged: (() => void) | undefined;
    const getFileResultCache = mock(() => cachedHighlight);
    const highlightFileAST = mock();
    const cleanUpTasks = mock();
    const unsubscribeFromStats = mock();
    const subscribeToStatChanges = mock((callback: () => void) => {
      notifyStatsChanged = callback;
      return unsubscribeFromStats;
    });
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      cleanUpTasks,
      getFileResultCache,
      highlightFileAST,
      isWorkingPool: mock(() => true),
      subscribeToStatChanges,
    };

    render(
      <PierreFileViewer filePath="src/AuthContext.test.tsx" content="export const value = 1;" />,
    );

    expect(screen.queryByTestId("pierre-file")).toBeNull();
    expect(screen.getByTestId("pierre-file-highlight-skeleton")).not.toBeNull();
    expect(highlightFileAST).toHaveBeenCalledTimes(1);

    cachedHighlight = CACHED_FILE_RESULT;
    const [observer] = highlightFileAST.mock.calls[0] ?? [];
    observer?.onHighlightSuccess();
    act(() => notifyStatsChanged?.());

    await waitFor(
      () => {
        expect(screen.getByTestId("pierre-file").getAttribute("data-mount-id")).toBe("1");
        expect(screen.queryByTestId("pierre-file-highlight-skeleton")).toBeNull();
      },
      { timeout: 1000 },
    );
    expect(cleanUpTasks).toHaveBeenCalledWith(observer);
    expect(unsubscribeFromStats).toHaveBeenCalledTimes(1);
    expect(getFileResultCache.mock.calls.length).toBeGreaterThan(1);
  });

  test("shows an actionable error when file highlighting fails", async () => {
    const highlightFileAST = mock();
    const cleanUpTasks = mock();
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      cleanUpTasks,
      highlightFileAST,
      isWorkingPool: mock(() => true),
    };

    render(
      <PierreFileViewer filePath="src/AuthContext.test.tsx" content="export const value = 1;" />,
    );

    const [observer] = highlightFileAST.mock.calls[0] ?? [];
    act(() => observer?.onHighlightError(new Error("worker failed")));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "Syntax highlighting failed for src/AuthContext.test.tsx",
      );
    });
    expect(screen.queryByTestId("pierre-file-highlight-skeleton")).toBeNull();
    expect(screen.queryByTestId("pierre-file")).toBeNull();
    expect(cleanUpTasks).toHaveBeenCalledWith(observer);
  });

  test("renders oversized code as terminal plain content without entering loading", () => {
    const subscribeToStatChanges = mock(() => () => undefined);
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      isWorkingPool: mock(() => true),
      subscribeToStatChanges,
    };
    const oversizedContent = Array.from(
      { length: 1001 },
      (_, index) => `export const value${index} = ${index};`,
    ).join("\n");

    render(<PierreFileViewer filePath="src/generated.ts" content={oversizedContent} />);

    expect(screen.queryByTestId("pierre-file-highlight-skeleton")).toBeNull();
    expect(screen.getByTestId("pierre-file").parentElement?.className).not.toContain("invisible");
    expect(subscribeToStatChanges).not.toHaveBeenCalled();
  });

  test("renders plain-text files immediately without a worker pool", () => {
    render(<PierreFileViewer filePath="notes.txt" content="No syntax highlighting required." />);

    expect(screen.getByTestId("pierre-file").parentElement?.className).not.toContain("invisible");
    expect(screen.queryByTestId("pierre-file-highlight-skeleton")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("updates file content between full height and the compact scroll area", () => {
    const content = Array.from({ length: 60 }, (_, index) => `Line ${index + 1}`).join("\n");
    const { rerender } = render(<PierreFileViewer filePath="notes.txt" content={content} />);
    const getScrollArea = (): Element | null =>
      screen.getByTestId("pierre-file").closest(".overflow-auto");

    expect(getScrollArea()?.className).toContain("max-h-[min(50vh,32rem)]");

    rerender(<PierreFileViewer filePath="notes.txt" content={content} heightMode="full" />);

    expect(getScrollArea()).toBeNull();
    expect(screen.getByTestId("pierre-file").getAttribute("data-file-contents")).toBe(content);

    rerender(<PierreFileViewer filePath="notes.txt" content={content} heightMode="scroll" />);

    expect(getScrollArea()?.className).toContain("max-h-[min(50vh,32rem)]");
  });

  test("shows an actionable error when the highlight worker pool is unavailable", () => {
    const subscribeToStatChanges = mock(() => () => undefined);
    workerPoolMock = {
      ...createDefaultWorkerPoolMock(),
      isWorkingPool: mock(() => false),
      subscribeToStatChanges,
    };

    render(
      <PierreFileViewer filePath="src/AuthContext.test.tsx" content="export const value = 1;" />,
    );

    expect(screen.getByRole("alert").textContent).toContain(
      "Syntax highlighting is unavailable for src/AuthContext.test.tsx",
    );
    expect(screen.queryByTestId("pierre-file-highlight-skeleton")).toBeNull();
    expect(screen.queryByTestId("pierre-file")).toBeNull();
    expect(subscribeToStatChanges).not.toHaveBeenCalled();
  });

  test("keeps the entire unreadable hunk visible as raw text", () => {
    const patch = "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n";
    render(<PierreDiffViewer patch={patch} filePath="src/app.ts" />);

    const fallback = screen.getByText(/@@ -1,2/);
    expect(fallback.textContent).toBe(patch);
    expect(fallback.parentElement?.className).toContain("overflow-auto");
    expect(fallback.parentElement?.className).toContain("max-h-[min(50vh,32rem)]");
    expect(fallback.className).toContain("whitespace-pre-wrap");
    expect(fallback.className).toContain("break-words");
  });

  test("renders full-height raw fallback diffs with horizontal line scrolling", () => {
    render(
      <PierreDiffViewer
        patch={"Index: src/app.ts\n=====\ninvalid diff body"}
        filePath="src/app.ts"
        heightMode="full"
        lineOverflow="scroll"
      />,
    );

    const fallback = screen.getByText(/invalid diff body/);
    expect(fallback.textContent).toBe("Index: src/app.ts\n=====\ninvalid diff body\n");
    expect(fallback.parentElement?.className).not.toContain("max-h-[min(50vh,32rem)]");
    expect(fallback.parentElement?.className).not.toContain("overflow-auto");
    expect(fallback.className).toContain("whitespace-pre");
    expect(fallback.className).toContain("overflow-x-auto");
    expect(fallback.className).not.toContain("break-words");
  });
});

const requireFileDiff = (
  fileDiff: ReturnType<
    (typeof import("./pierre-diff-viewer-model"))["getRenderableFileDiff"]
  >["fileDiff"],
) => {
  expect(fileDiff).not.toBeNull();
  if (fileDiff == null) {
    throw new Error("Expected parsed file diff metadata");
  }
  return fileDiff;
};

describe("getRenderableFileDiff", () => {
  test("normalizes hunk-only patches with the current file path", async () => {
    const result = getRenderableFileDiff("@@ -1 +1 @@\n-old\n+new\n", "src/hunk.tsx");

    expect(result.fallbackPatch).toBe(
      "--- a/src/hunk.tsx\n+++ b/src/hunk.tsx\n@@ -1 +1 @@\n-old\n+new\n",
    );
    expect(result.fileDiff?.name.endsWith("src/hunk.tsx")).toBe(true);
    expect(result.fileDiff?.lang).toBe("tsx");
  });

  test("assigns stable cache keys to parsed diffs for worker preloading", async () => {
    const patch =
      "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n";

    const firstResult = getRenderableFileDiff(patch, "src/app.ts");
    const secondResult = getRenderableFileDiff(patch, "src/app.ts");
    const renamedResult = getRenderableFileDiff(patch, "src/other.ts");

    expect(firstResult.fileDiff?.cacheKey).toBeString();
    expect(firstResult.fileDiff?.cacheKey).toBe(secondResult.fileDiff?.cacheKey);
    expect(firstResult.fileDiff?.cacheKey).not.toBe(renamedResult.fileDiff?.cacheKey);
  });

  test("keeps worker cache keys compact for large parsed diffs", async () => {
    const addedLines = Array.from({ length: 200 }, (_, index) => `+new-${index}`).join("\n");
    const patch = `diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -0,0 +1,200 @@\n${addedLines}\n`;
    const changedPatch = patch.replace("+new-199", "+changed");

    const result = getRenderableFileDiff(patch, "src/app.ts");
    const changedResult = getRenderableFileDiff(changedPatch, "src/app.ts");
    const cacheKey = result.fileDiff?.cacheKey;

    expect(cacheKey).toBeString();
    expect(cacheKey?.length).toBeLessThan(120);
    expect(cacheKey).not.toContain("new-199");
    expect(cacheKey).not.toBe(changedResult.fileDiff?.cacheKey);
  });

  test("keeps worker cache keys stable after renderable diff cache eviction", async () => {
    const originalPatch =
      "diff --git a/src/stable.ts b/src/stable.ts\n--- a/src/stable.ts\n+++ b/src/stable.ts\n@@ -1 +1 @@\n-old\n+new\n";

    const firstResult = getRenderableFileDiff(originalPatch, "src/stable.ts");
    for (let index = 0; index < 80; index += 1) {
      const filePath = `src/evict-${index}.ts`;
      getRenderableFileDiff(
        `diff --git a/${filePath} b/${filePath}\n--- a/${filePath}\n+++ b/${filePath}\n@@ -1 +1 @@\n-old-${index}\n+new-${index}\n`,
        filePath,
      );
    }
    const reloadedResult = getRenderableFileDiff(originalPatch, "src/stable.ts");

    expect(firstResult).not.toBe(reloadedResult);
    expect(firstResult.fileDiff?.cacheKey).toBe(reloadedResult.fileDiff?.cacheKey);
  });

  test("builds hunk action annotations for the first and subsequent hunks", async () => {
    const { fileDiff } = getRenderableFileDiff(twoHunkPatch, "src/app.ts");
    const annotations = getHunkActionAnnotations(requireFileDiff(fileDiff));

    expect(annotations).toEqual([
      {
        side: "additions",
        lineNumber: 1,
        metadata: { kind: "hunk-actions", hunkIndex: 0 },
      },
      {
        side: "additions",
        lineNumber: 10,
        metadata: { kind: "hunk-actions", hunkIndex: 1 },
      },
    ]);
  });

  test("falls back to deletion lines for delete-only hunks", async () => {
    const patch = [
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -2,2 +2,0 @@",
      "-removed one",
      "-removed two",
      "",
    ].join("\n");
    const { fileDiff } = getRenderableFileDiff(patch, "src/app.ts");

    expect(getHunkActionAnnotations(requireFileDiff(fileDiff))).toEqual([
      {
        side: "deletions",
        lineNumber: 3,
        metadata: { kind: "hunk-actions", hunkIndex: 0 },
      },
    ]);
  });

  test("puts an upward selection in document order", () => {
    const { fileDiff } = getRenderableFileDiff(selectionPatch, "src/app.ts");

    expect(
      buildPierreDiffSelection(requireFileDiff(fileDiff), {
        start: 3,
        end: 2,
        side: "additions",
        endSide: "additions",
      }),
    ).toMatchObject({
      selectedLines: { start: 2, end: 3, side: "additions", endSide: "additions" },
      startLine: 2,
      endLine: 3,
    });
  });

  test("builds an inline comment selection snapshot for old-side ranges", async () => {
    const patch = [
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -8,4 +8,2 @@",
      " eight",
      "-nine",
      "-ten",
      " eleven",
      "",
    ].join("\n");
    const { fileDiff } = getRenderableFileDiff(patch, "src/app.ts");

    expect(
      buildPierreDiffSelection(requireFileDiff(fileDiff), {
        start: 9,
        end: 10,
        side: "deletions",
        endSide: "deletions",
      }),
    ).toEqual({
      selectedLines: {
        start: 9,
        end: 10,
        side: "deletions",
        endSide: "deletions",
      },
      side: "old",
      startLine: 9,
      endLine: 10,
      codeContext: [
        { lineNumber: 8, text: "eight", isSelected: false },
        { lineNumber: 9, text: "nine", isSelected: true },
        { lineNumber: 10, text: "ten", isSelected: true },
        { lineNumber: 11, text: "eleven", isSelected: false },
      ],
      language: "typescript",
    });
  });

  test("rejects mixed-side selections for inline comments", async () => {
    const patch = [
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "",
    ].join("\n");
    const { fileDiff } = getRenderableFileDiff(patch, "src/app.ts");

    expect(
      buildPierreDiffSelection(requireFileDiff(fileDiff), {
        start: 1,
        end: 1,
        side: "deletions",
        endSide: "additions",
      }),
    ).toBeNull();
  });
});
