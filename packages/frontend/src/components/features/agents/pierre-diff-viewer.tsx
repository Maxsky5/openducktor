import {
  type BaseDiffOptions,
  type DiffLineAnnotation,
  type FileContents,
  type FileDiffMetadata,
  getFiletypeFromFileName,
  type SelectedLineRange,
} from "@pierre/diffs";
import {
  Virtualizer,
  File as PierreReactFile,
  FileDiff as PierreReactFileDiff,
} from "@pierre/diffs/react";
import type { LucideIcon } from "lucide-react";
import {
  type CSSProperties,
  type ComponentProps,
  memo,
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { useTheme } from "@/components/layout/theme-provider";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  PIERRE_DIFF_THEME as DIFF_THEME,
  PIERRE_HIGHLIGHT_LINE_LIMIT,
} from "@/lib/diff/pierre-config";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { cn } from "@/lib/utils";
import {
  hunkActionAnnotationMetadataSchema,
  type PierreDiffSelection,
} from "./pierre-diff-viewer-model";
import {
  buildPierreDiffSelection,
  getHunkActionAnnotations,
  getRenderableFileDiff,
} from "./pierre-diff-viewer-model";
import { useWorkerPool } from "./pierre-diff-viewer-react";

// ─── Types ─────────────────────────────────────────────────────────────────────

export type PierreDiffStyle = NonNullable<BaseDiffOptions["diffStyle"]>;
type PierreDiffIndicators = NonNullable<BaseDiffOptions["diffIndicators"]>;
type PierreLineOverflow = NonNullable<BaseDiffOptions["overflow"]>;
type PierreHunkSeparators = Exclude<NonNullable<BaseDiffOptions["hunkSeparators"]>, "custom">;
type PierreDiffHeightMode = "full" | "scroll" | "virtual";
/** A control shown at the end of each text chunk. */
export type PierreHunkAction = {
  id: string;
  label: string;
  icon: LucideIcon;
  variant?: "outline" | "destructive";
  onSelect: (hunkIndex: number) => void;
};
export type { PierreDiffSelection } from "./pierre-diff-viewer-model";

type PierreDiffViewerProps = {
  /** Raw unified diff / patch string (e.g. from `git diff`). */
  patch: string;
  filePath: string;
  /** Split (side-by-side) or unified (single-column) view. */
  diffStyle?: PierreDiffStyle;
  diffIndicators?: PierreDiffIndicators;
  lineOverflow?: PierreLineOverflow;
  hunkSeparators?: PierreHunkSeparators;
  heightMode?: PierreDiffHeightMode;
  /** Enable click-to-select on line numbers. */
  enableLineSelection?: boolean;
  enableGutterUtility?: boolean;
  hunkActions?: readonly PierreHunkAction[] | undefined;
  /** Keeps the chunk controls visible but unavailable, and names the reason. */
  hunkActionsDisabledReason?: string | null;
  selectedLines?: SelectedLineRange | null;
  onLineSelectionEnd?: ((selection: PierreDiffSelection | null) => void) | undefined;
  lineAnnotations?: DiffLineAnnotation<unknown>[];
  renderAnnotation?: ((annotation: DiffLineAnnotation<unknown>) => ReactElement | null) | undefined;
  /** CSS class applied to the wrapper. */
  className?: string;
};

type PierreDiffPreloaderProps = {
  patch: string;
  filePath: string;
  onComplete?: () => void;
};

type PierreFileViewerProps = {
  filePath: string;
  content: string;
  heightMode?: PierreDiffHeightMode;
  className?: string;
};

type PierreHighlightState = "ready" | "pending" | "unavailable";
type PierreWorkerPool = NonNullable<ReturnType<typeof useWorkerPool>>;
type PierreFileHighlightObserver = Parameters<PierreWorkerPool["highlightFileAST"]>[0];
type PierreDiffHighlightObserver = Parameters<PierreWorkerPool["highlightDiffAST"]>[0];
type PierreHighlightTarget =
  | { kind: "file"; file: FileContents; taskKey: string }
  | { kind: "diff"; fileDiff: FileDiffMetadata; taskKey: string };

const EMPTY_LINE_ANNOTATIONS: DiffLineAnnotation<unknown>[] = [];
type DiffCssProperties = CSSProperties & Record<`--diffs-${string}`, string | number>;
const DIFF_WRAPPER_STYLE: DiffCssProperties = {
  "--diffs-font-size": "12px",
  "--diffs-line-height": "1.5",
  "--diffs-tab-size": 2,
};
// A dark diff line takes a faint, clean tint of the dark diff colors of Pierre. Its own dark wash mixes
// a fifth of the hue toward gray, which looks dark and dull on black. The number column takes no wash.
const DARK_DIFF_LINE_CLASS_NAME =
  "dark:[--diffs-bg-addition-override:rgb(94_204_113/0.1)] dark:[--diffs-bg-deletion-override:rgb(255_103_98/0.1)] dark:[--diffs-bg-addition-number-override:transparent] dark:[--diffs-bg-deletion-number-override:transparent]";
const RAW_DIFF_FALLBACK_BASE_CLASS_NAME =
  "px-3 py-2 font-mono text-[11px] leading-5 text-foreground";
const HUNK_ACTIONS_ANNOTATION_CLASS_NAME = "pointer-events-none relative h-0";
const HUNK_ACTIONS_ANNOTATION_WRAPPER_CLASS_NAME = "contents";
const HUNK_ACTIONS_ANNOTATION_MARKER_ATTRIBUTE = "data-hunk-actions-annotation";
const HUNK_ACTIONS_CLASS_NAME =
  "pointer-events-auto absolute right-3 top-1 flex items-center gap-1 rounded-md bg-background/90 p-0.5 shadow-sm";
const HUNK_ACTION_BUTTON_CLASS_NAME = "h-6 gap-1 px-2 text-[11px]";
const PIERRE_VIEWER_SCROLL_CONTAINER_CLASS_NAME = "max-h-[min(50vh,32rem)] overflow-auto";
const PIERRE_HIGHLIGHT_SKELETON_WIDTHS = [
  "w-3/5",
  "w-4/5",
  "w-2/3",
  "w-5/6",
  "w-1/2",
  "w-3/4",
] as const;
const HUNK_ACTIONS_FLOATING_CSS = `
/* Pierre clips the code column. Leave space for controls below its last changed line. */
code[data-code]:has([data-line-annotation]:last-child) {
  padding-bottom: 36px !important;
}

[data-line-annotation]:has([${HUNK_ACTIONS_ANNOTATION_MARKER_ATTRIBUTE}]),
[data-gutter-buffer='annotation']:has([${HUNK_ACTIONS_ANNOTATION_MARKER_ATTRIBUTE}]) {
  --diffs-line-bg: transparent;
  min-height: 0 !important;
  height: 0 !important;
  overflow: visible !important;
  background-color: transparent !important;
}

[data-line-annotation]:has([${HUNK_ACTIONS_ANNOTATION_MARKER_ATTRIBUTE}]) [data-annotation-content],
[data-gutter-buffer='annotation']:has([${HUNK_ACTIONS_ANNOTATION_MARKER_ATTRIBUTE}]) [data-annotation-content] {
  position: relative;
  min-height: 0 !important;
  height: 0 !important;
  overflow: visible !important;
  background-color: transparent !important;
}
`;

const getPierreViewerContainerClassName = (heightMode: PierreDiffHeightMode): string =>
  cn("min-w-0", heightMode === "scroll" && PIERRE_VIEWER_SCROLL_CONTAINER_CLASS_NAME);

const getRawDiffFallbackClassName = (lineOverflow: PierreLineOverflow): string =>
  cn(
    RAW_DIFF_FALLBACK_BASE_CLASS_NAME,
    lineOverflow === "wrap" ? "whitespace-pre-wrap break-words" : "overflow-x-auto whitespace-pre",
  );

const getPierreFileHighlightState = (
  workerPool: ReturnType<typeof useWorkerPool>,
  file: FileContents,
  requiresHighlight: boolean,
  didHighlightFail: boolean,
): PierreHighlightState => {
  if (!requiresHighlight) {
    return "ready";
  }
  if (workerPool == null || !workerPool.isWorkingPool()) {
    return "unavailable";
  }
  if (workerPool.getFileResultCache(file) != null) {
    return "ready";
  }
  return didHighlightFail ? "unavailable" : "pending";
};

const getPierreDiffHighlightState = (
  workerPool: ReturnType<typeof useWorkerPool>,
  fileDiff: FileDiffMetadata | null,
  requiresHighlight: boolean,
  didHighlightFail: boolean,
): PierreHighlightState => {
  if (!requiresHighlight) {
    return "ready";
  }
  if (workerPool == null || !workerPool.isWorkingPool()) {
    return "unavailable";
  }
  if (fileDiff != null && workerPool.getDiffResultCache(fileDiff) != null) {
    return "ready";
  }
  return didHighlightFail ? "unavailable" : "pending";
};

const usePierreHighlightTaskFailure = ({
  target,
  workerPool,
  shouldStart,
}: {
  target: PierreHighlightTarget | null;
  workerPool: ReturnType<typeof useWorkerPool>;
  shouldStart: boolean;
}): boolean => {
  const reactId = useId();
  const [failedTaskKey, setFailedTaskKey] = useState<string | null>(null);
  const didHighlightFail = target != null && failedTaskKey === target.taskKey;

  useEffect(() => {
    if (!shouldStart || workerPool == null || target == null || didHighlightFail) {
      return;
    }

    const instanceId = `openducktor-highlight:${reactId}:${target.taskKey}`;
    const markHighlightFailed = () => setFailedTaskKey(target.taskKey);
    if (target.kind === "file") {
      const observer: PierreFileHighlightObserver = {
        __id: instanceId,
        onHighlightSuccess: () => undefined,
        onHighlightError: markHighlightFailed,
        onLocalFallback: markHighlightFailed,
      };
      workerPool.highlightFileAST(observer, target.file);
      return () => workerPool.cleanUpTasks(observer);
    }

    const observer: PierreDiffHighlightObserver = {
      __id: instanceId,
      onHighlightSuccess: () => undefined,
      onHighlightError: markHighlightFailed,
      onLocalFallback: markHighlightFailed,
    };
    workerPool.highlightDiffAST(observer, target.fileDiff);
    return () => workerPool.cleanUpTasks(observer);
  }, [didHighlightFail, reactId, shouldStart, target, workerPool]);

  return didHighlightFail;
};

const PierreHighlightSkeleton = ({
  filePath,
  testId,
}: {
  filePath: string;
  testId: string;
}): ReactElement => (
  <div
    className="col-start-1 row-start-1 space-y-2 overflow-hidden bg-background px-3 py-3"
    data-testid={testId}
    role="status"
    aria-label={`Highlighting ${filePath}`}
  >
    {PIERRE_HIGHLIGHT_SKELETON_WIDTHS.map((widthClassName) => (
      <Skeleton key={widthClassName} className={cn("h-3 rounded-sm", widthClassName)} />
    ))}
  </div>
);

const getContentMetrics = (value: string) => {
  let hash = 0x811c9dc5;
  let lineCount = 1;
  for (let index = 0; index < value.length; index += 1) {
    const charCode = value.charCodeAt(index);
    hash ^= charCode;
    hash = Math.imul(hash, 0x01000193);
    if (charCode === 10) {
      lineCount += 1;
    }
  }
  return { hash: (hash >>> 0).toString(36), lineCount } satisfies {
    hash: string;
    lineCount: number;
  };
};

export const PierreDiffPreloader = memo(function PierreDiffPreloader({
  patch,
  filePath,
  onComplete,
}: PierreDiffPreloaderProps): null {
  const workerPool = useWorkerPool();
  const { fileDiff } = useMemo(() => getRenderableFileDiff(patch, filePath), [filePath, patch]);

  useEffect(() => {
    if (workerPool == null || !workerPool.isWorkingPool() || fileDiff == null) {
      onComplete?.();
      return;
    }
    if (
      fileDiff.lang === "text" ||
      Math.max(fileDiff.additionLines.length, fileDiff.deletionLines.length) >
        PIERRE_HIGHLIGHT_LINE_LIMIT
    ) {
      onComplete?.();
      return;
    }
    if (workerPool.getDiffResultCache(fileDiff) != null) {
      onComplete?.();
      return;
    }

    let disposed = false;
    void workerPool.primeDiffHighlightCache(fileDiff).then(
      () => {
        if (!disposed) onComplete?.();
      },
      (cause: unknown) => {
        if (disposed) return;
        toast.error("Could not prepare syntax highlighting", {
          description: `${filePath}: ${errorMessage(cause)}. Open the diff to try again.`,
        });
        onComplete?.();
      },
    );
    return () => {
      disposed = true;
    };
  }, [fileDiff, filePath, onComplete, workerPool]);

  return null;
});

export const PierreFileViewer = memo(function PierreFileViewer({
  filePath,
  content,
  heightMode = "scroll",
  className,
}: PierreFileViewerProps): ReactElement {
  const { appearance } = useTheme();
  const workerPool = useWorkerPool();
  const { file, fileCacheKey, lineCount } = useMemo<{
    file: FileContents;
    fileCacheKey: string;
    lineCount: number;
  }>(() => {
    const metrics = getContentMetrics(content);
    const fileCacheKey = `${filePath}:${content.length}:${metrics.hash}`;
    return {
      file: {
        name: filePath,
        contents: content,
        lang: getFiletypeFromFileName(filePath),
        cacheKey: fileCacheKey,
      },
      fileCacheKey,
      lineCount: metrics.lineCount,
    };
  }, [content, filePath]);
  const requiresHighlight =
    content.length > 0 && file.lang !== "text" && lineCount <= PIERRE_HIGHLIGHT_LINE_LIMIT;
  const highlightStateBeforeSubscription = getPierreFileHighlightState(
    workerPool,
    file,
    requiresHighlight,
    false,
  );
  const highlightTarget = useMemo<PierreHighlightTarget>(
    () => ({ kind: "file", file, taskKey: fileCacheKey }),
    [file, fileCacheKey],
  );
  const didHighlightFail = usePierreHighlightTaskFailure({
    target: highlightTarget,
    workerPool,
    shouldStart: highlightStateBeforeSubscription === "pending",
  });
  const shouldSubscribeToHighlightCache =
    highlightStateBeforeSubscription === "pending" && !didHighlightFail;
  const subscribeToHighlightCache = useCallback(
    (onStoreChange: () => void) => {
      if (!shouldSubscribeToHighlightCache || workerPool == null) {
        return () => undefined;
      }
      return workerPool.subscribeToStatChanges(onStoreChange);
    },
    [shouldSubscribeToHighlightCache, workerPool],
  );
  const getHighlightCacheSnapshot = useCallback(
    () => getPierreFileHighlightState(workerPool, file, requiresHighlight, didHighlightFail),
    [didHighlightFail, file, requiresHighlight, workerPool],
  );
  const highlightState = useSyncExternalStore(
    subscribeToHighlightCache,
    getHighlightCacheSnapshot,
    () => (requiresHighlight ? "pending" : "ready"),
  );
  const options = useMemo(
    () => ({
      theme: DIFF_THEME,
      themeType: appearance,
      overflow: "wrap" as const,
      disableFileHeader: true,
      tokenizeMaxLength: PIERRE_HIGHLIGHT_LINE_LIMIT,
    }),
    [appearance],
  );
  const isHighlightReady = highlightState === "ready";

  if (highlightState === "unavailable") {
    return (
      <div className={cn("min-w-0", className)} style={DIFF_WRAPPER_STYLE}>
        <div
          className="px-3 py-4 text-sm text-destructive"
          role="alert"
        >{`Syntax highlighting ${didHighlightFail ? "failed" : "is unavailable"} for ${filePath}. Reload the session to try again.`}</div>
      </div>
    );
  }

  return (
    <div className={cn("min-w-0", DARK_DIFF_LINE_CLASS_NAME, className)} style={DIFF_WRAPPER_STYLE}>
      <div className={getPierreViewerContainerClassName(heightMode)}>
        <div className="grid min-w-0">
          {isHighlightReady ? (
            <div className="col-start-1 row-start-1 min-w-0">
              <PierreReactFile key={fileCacheKey} file={file} options={options} />
            </div>
          ) : (
            <PierreHighlightSkeleton filePath={filePath} testId="pierre-file-highlight-skeleton" />
          )}
        </div>
      </div>
    </div>
  );
});

// ─── Component ─────────────────────────────────────────────────────────────────

export const PierreDiffViewer = memo(function PierreDiffViewer({
  patch,
  filePath,
  diffStyle = "split",
  diffIndicators = "bars",
  lineOverflow = "wrap",
  hunkSeparators = "line-info",
  heightMode = "scroll",
  enableLineSelection = false,
  enableGutterUtility = false,
  hunkActions,
  hunkActionsDisabledReason = null,
  selectedLines,
  onLineSelectionEnd,
  lineAnnotations = EMPTY_LINE_ANNOTATIONS,
  renderAnnotation,
  className,
}: PierreDiffViewerProps): ReactElement {
  const { appearance } = useTheme();
  const isSelectionControlled = selectedLines !== undefined;
  const shouldMirrorSelectionChanges =
    isSelectionControlled &&
    onLineSelectionEnd != null &&
    (enableLineSelection || enableGutterUtility);
  const [transientSelectedLines, setTransientSelectedLines] = useState<
    SelectedLineRange | null | undefined
  >(undefined);
  const { fileDiff, fallbackPatch } = useMemo(
    () => getRenderableFileDiff(patch, filePath),
    [filePath, patch],
  );
  const lineDiffType: "word-alt" | "none" = diffStyle === "split" ? "word-alt" : "none";
  const hasHunkActions = hunkActions != null && hunkActions.length > 0;
  const mergedLineAnnotations = useMemo(
    () =>
      hasHunkActions && fileDiff != null
        ? [...lineAnnotations, ...getHunkActionAnnotations(fileDiff)]
        : lineAnnotations,
    [fileDiff, hasHunkActions, lineAnnotations],
  );
  const handleLineSelectionEnd = useMemo(
    () =>
      onLineSelectionEnd && fileDiff != null
        ? (range: SelectedLineRange | null) => {
            setTransientSelectedLines(undefined);
            onLineSelectionEnd(buildPierreDiffSelection(fileDiff, range));
          }
        : undefined,
    [fileDiff, onLineSelectionEnd],
  );
  const handleLineSelectionChange = useMemo(
    () =>
      shouldMirrorSelectionChanges
        ? (range: SelectedLineRange | null) => {
            setTransientSelectedLines(range);
          }
        : undefined,
    [shouldMirrorSelectionChanges],
  );
  const handleGutterUtilityClick = useMemo(
    () =>
      enableGutterUtility && handleLineSelectionEnd
        ? (range: SelectedLineRange) => {
            handleLineSelectionEnd(range);
          }
        : undefined,
    [enableGutterUtility, handleLineSelectionEnd],
  );
  const options = useMemo<
    NonNullable<ComponentProps<typeof PierreReactFileDiff>["options"]>
  >(() => {
    const nextOptions: NonNullable<ComponentProps<typeof PierreReactFileDiff>["options"]> = {
      theme: DIFF_THEME,
      themeType: appearance,
      diffStyle,
      diffIndicators,
      hunkSeparators,
      lineDiffType,
      overflow: lineOverflow,
      disableFileHeader: true,
      tokenizeMaxLength: PIERRE_HIGHLIGHT_LINE_LIMIT,
      enableLineSelection,
      enableGutterUtility: handleGutterUtilityClick != null,
    };
    if (handleLineSelectionChange) {
      nextOptions.onLineSelectionStart = handleLineSelectionChange;
      nextOptions.onLineSelectionChange = handleLineSelectionChange;
    }
    if (handleLineSelectionEnd) {
      nextOptions.onLineSelectionEnd = handleLineSelectionEnd;
    }
    if (handleGutterUtilityClick) {
      nextOptions.onGutterUtilityClick = handleGutterUtilityClick;
    }
    if (hasHunkActions) {
      nextOptions.unsafeCSS = HUNK_ACTIONS_FLOATING_CSS;
    }
    return nextOptions;
  }, [
    diffStyle,
    diffIndicators,
    hasHunkActions,
    enableLineSelection,
    handleGutterUtilityClick,
    handleLineSelectionChange,
    handleLineSelectionEnd,
    hunkSeparators,
    lineOverflow,
    lineDiffType,
    appearance,
  ]);
  const renderedSelectedLines =
    transientSelectedLines !== undefined ? transientSelectedLines : selectedLines;
  const selectedLinesProps =
    renderedSelectedLines !== undefined ? { selectedLines: renderedSelectedLines } : {};
  const handleRenderAnnotation = useCallback(
    (annotation: DiffLineAnnotation<unknown>) => {
      const metadata = annotation.metadata;
      const metadataResult = hunkActionAnnotationMetadataSchema.safeParse(metadata);
      if (metadataResult.success && hunkActions) {
        const { hunkIndex } = metadataResult.data;
        return (
          <div className={HUNK_ACTIONS_ANNOTATION_WRAPPER_CLASS_NAME}>
            <div
              className={HUNK_ACTIONS_ANNOTATION_CLASS_NAME}
              {...{ [HUNK_ACTIONS_ANNOTATION_MARKER_ATTRIBUTE]: "true" }}
            >
              <div
                role="group"
                aria-label={`Chunk ${hunkIndex + 1} actions`}
                className={HUNK_ACTIONS_CLASS_NAME}
              >
                {hunkActions.map(({ id, label, icon: Icon, variant = "outline", onSelect }) => (
                  <Button
                    key={id}
                    className={cn(
                      HUNK_ACTION_BUTTON_CLASS_NAME,
                      "disabled:pointer-events-auto disabled:cursor-not-allowed",
                    )}
                    variant="outline"
                    size="sm"
                    aria-label={`${label} chunk ${hunkIndex + 1} in ${filePath}`}
                    title={hunkActionsDisabledReason ?? `${label} in ${filePath}`}
                    data-testid={`agent-studio-git-hunk-${id}-button`}
                    data-variant={variant}
                    disabled={hunkActionsDisabledReason !== null}
                    onClick={() => onSelect(hunkIndex)}
                  >
                    <Icon
                      className={cn("size-3.5", variant === "destructive" && "text-destructive")}
                    />
                    <span>{label}</span>
                  </Button>
                ))}
              </div>
            </div>
          </div>
        );
      }

      return renderAnnotation?.(annotation) ?? null;
    },
    [filePath, hunkActions, hunkActionsDisabledReason, renderAnnotation],
  );

  let content: ReactElement;
  if (fileDiff == null) {
    content = <pre className={getRawDiffFallbackClassName(lineOverflow)}>{fallbackPatch}</pre>;
  } else {
    content = (
      <PierreReactFileDiff
        fileDiff={fileDiff}
        {...selectedLinesProps}
        options={options}
        lineAnnotations={mergedLineAnnotations}
        renderAnnotation={handleRenderAnnotation}
      />
    );
  }

  return (
    <div className={cn("min-w-0", DARK_DIFF_LINE_CLASS_NAME, className)} style={DIFF_WRAPPER_STYLE}>
      {heightMode === "virtual" ? (
        <Virtualizer className={PIERRE_VIEWER_SCROLL_CONTAINER_CLASS_NAME}>{content}</Virtualizer>
      ) : (
        <div className={getPierreViewerContainerClassName(heightMode)}>{content}</div>
      )}
    </div>
  );
});

export const PierrePreloadedDiffViewer = memo(function PierrePreloadedDiffViewer(
  props: PierreDiffViewerProps,
): ReactElement {
  const { className, ...viewerProps } = props;
  const workerPool = useWorkerPool();
  const { fileDiff } = useMemo(
    () => getRenderableFileDiff(props.patch, props.filePath),
    [props.filePath, props.patch],
  );
  const fileDiffCacheKey = fileDiff?.cacheKey ?? null;
  const diffLineCount =
    fileDiff == null ? 0 : Math.max(fileDiff.additionLines.length, fileDiff.deletionLines.length);
  const requiresHighlight =
    fileDiff != null &&
    diffLineCount > 0 &&
    fileDiff.lang !== "text" &&
    diffLineCount <= PIERRE_HIGHLIGHT_LINE_LIMIT;
  const highlightStateBeforeSubscription = getPierreDiffHighlightState(
    workerPool,
    fileDiff,
    requiresHighlight,
    false,
  );
  const highlightTarget = useMemo<PierreHighlightTarget | null>(
    () =>
      fileDiff == null || fileDiffCacheKey == null
        ? null
        : { kind: "diff", fileDiff, taskKey: fileDiffCacheKey },
    [fileDiff, fileDiffCacheKey],
  );
  const didHighlightFail = usePierreHighlightTaskFailure({
    target: highlightTarget,
    workerPool,
    shouldStart: highlightStateBeforeSubscription === "pending",
  });
  const shouldSubscribeToHighlightCache =
    highlightStateBeforeSubscription === "pending" && !didHighlightFail;
  const subscribeToHighlightCache = useCallback(
    (onStoreChange: () => void) => {
      if (!shouldSubscribeToHighlightCache || workerPool == null) {
        return () => undefined;
      }
      return workerPool.subscribeToStatChanges(onStoreChange);
    },
    [shouldSubscribeToHighlightCache, workerPool],
  );
  const getHighlightCacheSnapshot = useCallback(
    () => getPierreDiffHighlightState(workerPool, fileDiff, requiresHighlight, didHighlightFail),
    [didHighlightFail, fileDiff, requiresHighlight, workerPool],
  );
  const highlightState = useSyncExternalStore(
    subscribeToHighlightCache,
    getHighlightCacheSnapshot,
    () => (requiresHighlight ? "pending" : "ready"),
  );
  const isHighlightReady = highlightState === "ready";

  if (highlightState === "unavailable") {
    return (
      <div className={cn("min-w-0", className)} style={DIFF_WRAPPER_STYLE}>
        <div
          className="px-3 py-4 text-sm text-destructive"
          role="alert"
        >{`Syntax highlighting ${didHighlightFail ? "failed" : "is unavailable"} for ${props.filePath}. Reload the session to try again.`}</div>
      </div>
    );
  }

  return (
    <div className={cn("grid min-w-0", className)}>
      {isHighlightReady ? (
        <div className="col-start-1 row-start-1 min-w-0">
          <PierreDiffViewer key={fileDiffCacheKey} {...viewerProps} />
        </div>
      ) : (
        <PierreHighlightSkeleton
          filePath={props.filePath}
          testId="pierre-diff-highlight-skeleton"
        />
      )}
    </div>
  );
});
