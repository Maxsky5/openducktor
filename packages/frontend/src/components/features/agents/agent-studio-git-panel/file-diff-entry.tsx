import { GIT_INLINE_DIFF_LIMITS, type ShortcutActionId } from "@openducktor/contracts";
import {
  diffPreviewNotice,
  unplacedCommentsNotice,
} from "@openducktor/frontend-core/git/model/diff-preview";
import {
  ShortcutScope,
  ShortcutButton,
  useShortcutTitle,
} from "@/features/shortcuts/shortcut-controls";
import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import {
  gitPatchIdentity,
  type GitFileDiffView,
} from "@openducktor/frontend-core/git/use-git-file-patches";
import { Button } from "@/components/ui/button";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FolderGit2,
  LoaderCircle,
  type LucideIcon,
  MessageSquare,
  Undo2,
} from "lucide-react";
import {
  type MouseEvent,
  memo,
  type ReactElement,
  type RefCallback,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  PierreDiffStyle,
  PierreHunkAction,
} from "@/components/features/agents/pierre-diff-viewer";
import { PierreDiffViewer } from "@/components/features/agents/pierre-diff-viewer";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { DiffScope, GitChangeIntent } from "@openducktor/frontend-core/git/contracts";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { arraysEqual } from "@/lib/arrays-equal";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { FileTypeIcon } from "@/components/ui/file-type-icon";
import { cn } from "@/lib/utils";
import type { InlineCommentDraft } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import {
  FILE_LIST_ROW_CLASS_NAME,
  FILE_STATUS_COLOR,
  FILE_STATUS_LETTER,
  fileListRowStyle,
} from "./constants";
import type { FileRow, RowLabel } from "./file-list-rows";
import type { HighlightRange } from "./file-list-search";
import type { FileListViewMode } from "./file-list-view-preference";
import {
  chunkActionUnavailableReason,
  discardFileLabel,
  discardUnavailableReason,
  fileIntent,
  GROUP_TOGGLE,
  type GitFileRowActions,
} from "./git-file-row-actions";
import { HighlightedText } from "./highlighted-text";
import { FileRowMenu } from "./file-row-menu";
import {
  type FileDiffAnnotationAction,
  type FileDiffAnnotationState,
  useFileDiffCommentAnnotations,
} from "./use-file-diff-comment-annotations";

const areFileDiffsEqual = (left: GitFileDiffView, right: GitFileDiffView): boolean =>
  left.file === right.file &&
  left.type === right.type &&
  left.additions === right.additions &&
  left.deletions === right.deletions &&
  gitPatchIdentity(left) === gitPatchIdentity(right) &&
  left.patchRead === right.patchRead &&
  left.diff === right.diff;

const areRangesEqual = (left: HighlightRange, right: HighlightRange): boolean =>
  left.start === right.start && left.end === right.end;

const areLabelsEqual = (left: RowLabel | null, right: RowLabel | null): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.text === right.text &&
    arraysEqual(left.highlights, right.highlights, areRangesEqual));

const areFileRowsEqual = (left: FileRow, right: FileRow): boolean =>
  left === right ||
  (left.depth === right.depth &&
    areLabelsEqual(left.name, right.name) &&
    areLabelsEqual(left.directory, right.directory) &&
    areFileDiffsEqual(left.diff, right.diff));

const DIFF_BODY_CONTAINER_STYLE = {
  contain: "layout paint",
} as const;

type FileDiffEntryProps = {
  row: FileRow;
  viewMode: FileListViewMode;
  diffScope: DiffScope;
  ownerKey: string | null;
  commentPlaceholder?: string | undefined;
  fileComments: InlineCommentDraft[];
  annotationState: FileDiffAnnotationState;
  onAnnotationAction: (
    filePath: string,
    diffText: string,
    action: FileDiffAnnotationAction,
  ) => void;
  viewState: {
    isConflicted: boolean;
    reserveConflictSlot: boolean;
    isExpanded: boolean;
  };
  onToggle: (filePath: string) => void;
  onViewFile: ((filePath: string) => void) | null;
  diffStyle: PierreDiffStyle;
  /** Stage, unstage, and discard controls. Review-only lists have none. */
  rowActions: GitFileRowActions | null;
  /** The file action that runs now, or null. */
  runningAction: GitChangeIntent["action"] | null;
  /** True while a change runs and the diff is open. Chunk numbers can move until it ends. */
  isChangeRunning: boolean;
};

function FileDiffEntryLabel({ row }: { row: FileRow }): ReactElement {
  const { diff, name, directory } = row;
  // Without a directory line, the hover shows the full path from the outer title.
  return (
    // The label sits above the row overlay of the toggle button, so its path tooltip still shows.
    <span
      className="relative z-[1] flex min-w-0 flex-1 flex-col gap-0.5 overflow-hidden"
      data-testid="agent-studio-git-file-path"
      title={diff.file}
    >
      <span
        className="block truncate leading-tight font-medium"
        title={directory ? name.text : undefined}
      >
        <HighlightedText label={name} />
      </span>
      {directory ? (
        <span
          className="block truncate text-[10px] leading-tight text-muted-foreground"
          title={directory.text}
        >
          <HighlightedText label={directory} />
        </span>
      ) : null}
    </span>
  );
}

type RowStatus = {
  isConflicted: boolean;
  isExpanded: boolean;
  reserveConflictSlot: boolean;
  statusColor: string;
  fileCommentCount: number;
};

function RowActionButton({
  shortcutId,
  label,
  icon: Icon,
  isPending,
  disabledReason,
  testId,
  destructive = false,
  onClick,
}: {
  shortcutId?: ShortcutActionId;
  label: string;
  icon: LucideIcon;
  isPending: boolean;
  disabledReason: string | null;
  testId: string;
  destructive?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  return (
    <ShortcutButton
      shortcutId={shortcutId}
      type="button"
      variant="ghost"
      size="icon"
      className="size-6 text-muted-foreground hover:text-foreground disabled:pointer-events-auto disabled:cursor-not-allowed"
      aria-label={label}
      title={disabledReason ?? label}
      // A running action takes no second click. Other changes wait in the queue.
      disabled={disabledReason !== null || isPending}
      data-testid={testId}
      onClick={onClick}
    >
      {isPending ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : (
        <Icon className={cn("size-3.5", destructive && "text-destructive")} />
      )}
    </ShortcutButton>
  );
}

function FileRowActionBar({
  filePath,
  rowActions,
  runningAction,
  discardUnavailable,
  onOpenMenu,
}: {
  filePath: string;
  rowActions: GitFileRowActions | null;
  runningAction: GitChangeIntent["action"] | null;
  discardUnavailable: string | null;
  onOpenMenu: (event: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  const pending = (action: GitChangeIntent["action"]) => runningAction === action;
  const toggle = GROUP_TOGGLE[rowActions?.group ?? "unstaged"];
  const anyPending = runningAction !== null;
  return (
    // Only a hover or keyboard focus shows the actions, so a click on the row does not keep them.
    <div
      className={cn(
        "relative z-10 shrink-0 items-center gap-0.5",
        anyPending
          ? "flex"
          : "hidden group-hover/file-row:flex group-has-[:focus-visible]/file-row:flex",
      )}
    >
      {rowActions ? (
        <>
          <RowActionButton
            shortcutId="git-discard"
            label={discardFileLabel(rowActions.group)}
            icon={Undo2}
            destructive
            isPending={pending("discard")}
            disabledReason={rowActions.disabledReason ?? discardUnavailable}
            testId="agent-studio-git-discard-file-button"
            onClick={() => rowActions.onChange(fileIntent(rowActions, "discard", filePath))}
          />
          <RowActionButton
            shortcutId={`git-${toggle.action}`}
            label={`${toggle.label} file`}
            icon={toggle.icon}
            isPending={pending(toggle.action)}
            disabledReason={rowActions.disabledReason}
            testId={`agent-studio-git-${toggle.action}-file-button`}
            onClick={() => rowActions.onChange(fileIntent(rowActions, toggle.action, filePath))}
          />
        </>
      ) : null}
      <RowActionButton
        label={`More actions for ${filePath}`}
        icon={Ellipsis}
        isPending={false}
        disabledReason={null}
        testId="agent-studio-git-file-menu-button"
        onClick={onOpenMenu}
      />
    </div>
  );
}

function FileDiffEntryHeader({
  row,
  viewMode,
  status,
  rowActions,
  runningAction,
  onToggle,
  onViewFile,
}: {
  row: FileRow;
  viewMode: FileListViewMode;
  status: RowStatus;
  rowActions: GitFileRowActions | null;
  runningAction: GitChangeIntent["action"] | null;
  onToggle: (filePath: string) => void;
  onViewFile: ((filePath: string) => void) | null;
}): ReactElement {
  const { diff } = row;
  const { fileCommentCount, isConflicted, isExpanded, reserveConflictSlot, statusColor } = status;
  const triggerRef = useRef<HTMLDivElement>(null);
  const { copyToClipboard } = useCopyToClipboard({ successMessage: "Relative path copied" });
  const shortcutOwner = useLocalShortcuts(triggerRef, [
    {
      id: "git-copy-path" as const,
      run: () => {
        void copyToClipboard(diff.file);
      },
    },
    {
      id: "git-open-file" as const,
      run: () => onViewFile?.(diff.file),
      disabledReason: onViewFile && diff.type !== "deleted" ? null : "File preview is unavailable.",
    },
    {
      id: "git-open-diff" as const,
      run: () => {
        if (!isExpanded) onToggle(diff.file);
      },
    },
    ...(["stage", "unstage", "discard"] as const).map((action) => ({
      id: `git-${action}` as const,
      run: () => rowActions?.onChange(fileIntent(rowActions, action, diff.file)),
      disabledReason: !rowActions
        ? "No working tree action is available."
        : (rowActions.disabledReason ??
          (action === "discard"
            ? discardUnavailableReason(diff)
            : GROUP_TOGGLE[rowActions.group].action === action
              ? null
              : "This action does not apply to the file.")),
    })),
  ]);
  const diffTitle = useShortcutTitle(
    "git-open-diff",
    `Open diff for ${diff.file}`,
    !status.isExpanded,
    shortcutOwner,
  );
  // A menu must not act on content that changed after it opened, so a change closes it.
  const [menu, setMenu] = useState({ open: false, content: gitPatchIdentity(diff), generation: 0 });
  // The menu stays mounted with its kept view, so a switch closes it.
  useOnSessionViewHide(() =>
    setMenu((current) => (current.open ? { ...current, open: false } : current)),
  );
  if (menu.open && menu.content !== gitPatchIdentity(diff)) {
    setMenu({ open: false, content: gitPatchIdentity(diff), generation: menu.generation + 1 });
  }
  const openMenu = (event: MouseEvent<HTMLButtonElement>): void => {
    const bounds = event.currentTarget.getBoundingClientRect();
    triggerRef.current?.dispatchEvent(
      new globalThis.MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: bounds.left,
        clientY: bounds.bottom,
      }),
    );
  };

  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <ContextMenu
        key={menu.generation}
        open={menu.open}
        onOpenChange={(open) =>
          setMenu((current) => ({ ...current, open, content: gitPatchIdentity(diff) }))
        }
      >
        <ContextMenuTrigger asChild>
          <div
            ref={triggerRef}
            className="group/file-row relative flex min-w-0 items-center hover:bg-muted/50"
          >
            {/* The button covers the whole row, so a click on the counts also toggles the diff. */}
            <button
              type="button"
              className={cn(
                FILE_LIST_ROW_CLASS_NAME,
                "w-auto flex-1 overflow-hidden pr-2 after:absolute after:inset-0",
              )}
              style={fileListRowStyle(viewMode, row.depth)}
              aria-label={`Toggle diff for ${diff.file}`}
              title={diffTitle}
              aria-expanded={isExpanded}
              data-testid="agent-studio-git-file-toggle-button"
              onClick={() => onToggle(diff.file)}
            >
              {isExpanded ? (
                <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
              )}
              {diff.type === "submodule" ? (
                <FolderGit2 className={cn("size-3.5 shrink-0", statusColor)} />
              ) : (
                <FileTypeIcon filePath={diff.file} className="text-muted-foreground" />
              )}
              {isConflicted ? (
                <AlertTriangle
                  className="size-3.5 shrink-0 text-warning-muted"
                  aria-label="Unresolved conflict"
                  data-testid="agent-studio-git-file-conflict-indicator"
                />
              ) : reserveConflictSlot ? (
                <span
                  className="inline-flex size-3.5 shrink-0 items-center justify-center"
                  data-testid="agent-studio-git-file-conflict-slot"
                />
              ) : null}
              <FileDiffEntryLabel row={row} />
            </button>
            <FileRowActionBar
              filePath={diff.file}
              rowActions={rowActions}
              runningAction={runningAction}
              discardUnavailable={discardUnavailableReason(diff)}
              onOpenMenu={openMenu}
            />
            <span
              className="ml-1 flex shrink-0 items-center justify-end gap-2 pr-3"
              data-testid="agent-studio-git-file-stats"
            >
              {fileCommentCount > 0 ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-foreground"
                  data-testid="agent-studio-git-file-comment-count"
                >
                  <MessageSquare className="size-3" />
                  <span>{fileCommentCount}</span>
                </span>
              ) : null}
              <span className="flex shrink-0 items-center justify-end gap-1 font-mono text-[10px] whitespace-nowrap tabular-nums">
                {FILE_STATUS_LETTER.has(diff.type) ? (
                  <span
                    className={cn("font-semibold", statusColor)}
                    title={diff.type}
                    data-testid="agent-studio-git-file-status-letter"
                  >
                    {FILE_STATUS_LETTER.get(diff.type)}
                  </span>
                ) : null}
                {diff.additions > 0 ? (
                  <span className="text-success-muted">+{diff.additions}</span>
                ) : null}
                {diff.deletions > 0 ? (
                  <span className="text-destructive-muted">-{diff.deletions}</span>
                ) : null}
              </span>
            </span>
          </div>
        </ContextMenuTrigger>
        {/* A closed menu still mounts its content parts, which doubles the cost of a long list. */}
        {menu.open ? (
          <FileRowMenu
            shortcutOwner={triggerRef}
            onShortcut={() => setMenu((current) => ({ ...current, open: false }))}
            filePath={diff.file}
            isDeleted={diff.type === "deleted"}
            rowActions={rowActions}
            discardUnavailable={discardUnavailableReason(diff)}
            onViewFile={onViewFile}
          />
        ) : null}
      </ContextMenu>
    </ShortcutScope>
  );
}

const CHANGE_RUNNING_REASON = "Wait for the current change to finish.";

const hunkActionsFor = (
  rowActions: GitFileRowActions,
  filePath: string,
): readonly PierreHunkAction[] => {
  const hunk = (action: "stage" | "unstage" | "discard") => (hunkIndex: number) =>
    rowActions.onChange({
      action,
      group: rowActions.group,
      selection: { kind: "hunk", filePath, hunkIndex },
    });
  const discard: PierreHunkAction = {
    id: "discard",
    label: "Discard",
    icon: Undo2,
    variant: "destructive",
    onSelect: hunk("discard"),
  };
  const { action, label, icon } = GROUP_TOGGLE[rowActions.group];
  return [discard, { id: action, label, icon, onSelect: hunk(action) }];
};

type DiffBodyProps = {
  onViewFile: FileDiffEntryProps["onViewFile"];
  diff: GitFileDiffView;
  diffScope: DiffScope;
  ownerKey: string | null;
  commentPlaceholder?: string | undefined;
  fileComments: InlineCommentDraft[];
  annotationState: FileDiffAnnotationState;
  dispatchAnnotation: (action: FileDiffAnnotationAction) => void;
  diffStyle: PierreDiffStyle;
  shouldRender: boolean;
  isExpanded: boolean;
  rowActions: GitFileRowActions | null;
  isChangeRunning: boolean;
  bodyRef: RefCallback<HTMLDivElement>;
};

function viewerLayout(diff: GitFileDiffView, bodyHeight: string | null) {
  if (bodyHeight) return { heightMode: "virtual", className: "h-full" } as const;
  if (diff.deferredPatch) return { heightMode: "full" } as const;
  return {};
}

// A group may run out of space before it reaches an ordinary file. Reserve a
// scroll box only if the file itself exceeds the normal viewer's budget.
function virtualBodyHeight(diff: GitFileDiffView): string | null {
  const lines = diff.additions + diff.deletions;
  if (
    !diff.deferredPatch ||
    (diff.deferredPatch.bytes <= GIT_INLINE_DIFF_LIMITS.bytes &&
      lines <= GIT_INLINE_DIFF_LIMITS.lines)
  ) {
    return null;
  }
  return lines <= 1 ? "h-28" : "h-[min(50vh,32rem)]";
}

function estimatedBodyHeight(diff: GitFileDiffView, style: PierreDiffStyle): number {
  const lines =
    style === "split" ? Math.max(diff.additions, diff.deletions) : diff.additions + diff.deletions;
  // Pierre uses a 12 px font at 1.5 line height. Allow space for the heading and padding.
  return Math.max(112, 64 + lines * 18);
}

function FileDiffEntryBody(props: DiffBodyProps): ReactElement | null {
  const { diff, shouldRender } = props;
  const read = diff.patchRead;
  if (!shouldRender) {
    return null;
  }

  const bodyHeight = virtualBodyHeight(diff);
  if (diff.deferredPatch && read?.kind !== "ready") {
    return (
      <div
        className={cn(
          "flex justify-center gap-2 border-t border-border/50 p-3 text-xs text-muted-foreground",
          bodyHeight ? ["items-center", bodyHeight] : "items-start",
        )}
        style={bodyHeight ? undefined : { height: estimatedBodyHeight(diff, props.diffStyle) }}
      >
        {read?.kind === "error" ? (
          <>
            <span role="alert" className="break-all text-destructive">
              {read.message}
            </span>
            <Button size="sm" variant="outline" onClick={read.retry}>
              Retry
            </Button>
          </>
        ) : (
          <span role="status" className="fade-in-late flex items-center gap-2">
            <LoaderCircle className="size-4 animate-spin" />
            Loading diff…
          </span>
        )}
      </div>
    );
  }

  return <FileDiffContent {...props} bodyHeight={bodyHeight} />;
}

function PatchNotice({
  diff,
  rowActions,
  onViewFile,
  chunkUnavailable,
  cut,
}: Pick<DiffBodyProps, "diff" | "rowActions" | "onViewFile"> & {
  chunkUnavailable: string | null;
  cut: boolean;
}) {
  const hasDiffContent = diff.diff.length > 0;
  return (
    <>
      {cut && diff.deferredPatch ? (
        <div className="flex items-center justify-between gap-2 px-3 pt-2 text-[11px] text-muted-foreground">
          <span>
            {diffPreviewNotice(diff.deferredPatch.bytes, hasDiffContent)}
            {rowActions && chunkUnavailable ? ` ${chunkUnavailable} Use the file actions.` : null}
          </span>
          {onViewFile && diff.type !== "deleted" ? (
            <Button size="sm" variant="outline" onClick={() => onViewFile(diff.file)}>
              View file
            </Button>
          ) : null}
        </div>
      ) : null}
      {rowActions && chunkUnavailable && !cut ? (
        <p
          className="px-3 pt-2 text-[11px] text-muted-foreground"
          data-testid="agent-studio-git-chunk-actions-unavailable"
        >
          {chunkUnavailable} Use the file actions.
        </p>
      ) : null}
    </>
  );
}

function UnplacedComments({
  cut,
  unplacedComments,
  renderComment,
}: Pick<ReturnType<typeof useFileDiffCommentAnnotations>, "unplacedComments" | "renderComment"> & {
  cut: boolean;
}) {
  return unplacedComments.length > 0 ? (
    <div className="space-y-2 px-3 pt-3" data-testid="agent-studio-git-unplaced-comments">
      <p className="text-[11px] text-muted-foreground">{unplacedCommentsNotice(cut)}</p>
      {unplacedComments.map((comment) => (
        <div key={comment.id}>{renderComment(comment)}</div>
      ))}
    </div>
  ) : null;
}

function FileDiffContent({
  diff,
  diffScope,
  ownerKey,
  commentPlaceholder,
  fileComments,
  annotationState,
  dispatchAnnotation,
  diffStyle,
  bodyHeight,
  isExpanded,
  rowActions,
  isChangeRunning,
  bodyRef,
  onViewFile,
}: DiffBodyProps & { bodyHeight: string | null }): ReactElement | null {
  const {
    selectedLines,
    hasOpenAnnotationForm,
    handleLineSelectionEnd,
    lineAnnotations,
    renderAnnotation,
    unplacedComments,
    renderComment,
  } = useFileDiffCommentAnnotations({
    ownerKey,
    commentPlaceholder,
    diff,
    diffScope,
    fileComments,
    annotationState,
    dispatchAnnotation,
  });
  const read = diff.patchRead;
  const cut = read?.kind === "ready" && read.truncated;
  const chunkUnavailable = rowActions ? chunkActionUnavailableReason(diff) : null;
  const hunkActions = useMemo(
    () =>
      rowActions && chunkUnavailable === null ? hunkActionsFor(rowActions, diff.file) : undefined,
    [chunkUnavailable, diff.file, rowActions],
  );

  const hasDiffContent = diff.diff.trim().length > 0;
  const canSelect = ownerKey !== null && !hasOpenAnnotationForm;
  return (
    <div
      ref={bodyRef}
      className={cn(
        "border-t border-border/50",
        bodyHeight && ["flex flex-col overflow-auto", bodyHeight],
        !isExpanded && "hidden",
      )}
      style={DIFF_BODY_CONTAINER_STYLE}
    >
      <PatchNotice
        diff={diff}
        rowActions={rowActions}
        onViewFile={onViewFile}
        cut={cut}
        chunkUnavailable={chunkUnavailable}
      />
      <UnplacedComments
        cut={cut}
        unplacedComments={unplacedComments}
        renderComment={renderComment}
      />
      {hasDiffContent ? (
        <div className={cn("space-y-3 p-3", bodyHeight && "min-h-0 flex-1")}>
          <PierreDiffViewer
            {...viewerLayout(diff, bodyHeight)}
            patch={diff.diff}
            filePath={diff.file}
            diffStyle={diffStyle}
            enableLineSelection={canSelect}
            enableGutterUtility={canSelect}
            selectedLines={selectedLines}
            onLineSelectionEnd={handleLineSelectionEnd}
            lineAnnotations={lineAnnotations}
            renderAnnotation={renderAnnotation}
            hunkActions={hunkActions}
            hunkActionsDisabledReason={
              rowActions?.disabledReason ?? (isChangeRunning ? CHANGE_RUNNING_REASON : null)
            }
          />
        </div>
      ) : (
        !cut && (
          <div className="p-3 text-xs italic text-muted-foreground">
            No diff content available for {diff.file}
          </div>
        )
      )}
    </div>
  );
}

function FileDiffEntry({
  row,
  viewMode,
  diffScope,
  ownerKey,
  commentPlaceholder,
  fileComments,
  annotationState,
  onAnnotationAction,
  viewState,
  onToggle,
  onViewFile,
  diffStyle,
  rowActions,
  runningAction,
  isChangeRunning,
}: FileDiffEntryProps): ReactElement {
  const { diff } = row;
  const { isConflicted, reserveConflictSlot, isExpanded } = viewState;
  const statusColor = FILE_STATUS_COLOR.get(diff.type) ?? "text-muted-foreground";
  const hasDiffContent = diff.diff.trim().length > 0;

  const [hasMountedDiffBody, setHasMountedDiffBody] = useState(false);
  const bodyRef = useCallback(
    (element: HTMLDivElement | null): void => {
      if (element && hasDiffContent) {
        setHasMountedDiffBody(true);
      }
    },
    [hasDiffContent],
  );
  const shouldRenderPersistedDiffBody = !diff.deferredPatch && hasDiffContent && hasMountedDiffBody;
  const shouldRenderDiffBody = isExpanded || shouldRenderPersistedDiffBody;
  const identity = gitPatchIdentity(diff);
  const dispatchAnnotation = useCallback(
    (action: FileDiffAnnotationAction) => onAnnotationAction(diff.file, identity, action),
    [diff.file, identity, onAnnotationAction],
  );

  return (
    <div className="min-w-0 max-w-full">
      <FileDiffEntryHeader
        row={row}
        viewMode={viewMode}
        status={{
          fileCommentCount: fileComments.length,
          isConflicted,
          isExpanded,
          reserveConflictSlot,
          statusColor,
        }}
        rowActions={rowActions}
        runningAction={runningAction}
        onToggle={onToggle}
        onViewFile={onViewFile}
      />
      <FileDiffEntryBody
        diff={diff}
        diffScope={diffScope}
        ownerKey={ownerKey}
        commentPlaceholder={commentPlaceholder}
        fileComments={fileComments}
        annotationState={annotationState}
        dispatchAnnotation={dispatchAnnotation}
        diffStyle={diffStyle}
        shouldRender={shouldRenderDiffBody}
        isExpanded={isExpanded}
        rowActions={rowActions}
        isChangeRunning={isChangeRunning}
        bodyRef={bodyRef}
        onViewFile={onViewFile}
      />
    </div>
  );
}

export const FileDiffEntryWithMemo = memo(
  FileDiffEntry,
  (previous, next) =>
    previous.viewMode === next.viewMode &&
    previous.viewState.isExpanded === next.viewState.isExpanded &&
    previous.diffScope === next.diffScope &&
    previous.ownerKey === next.ownerKey &&
    previous.commentPlaceholder === next.commentPlaceholder &&
    previous.viewState.isConflicted === next.viewState.isConflicted &&
    previous.viewState.reserveConflictSlot === next.viewState.reserveConflictSlot &&
    previous.diffStyle === next.diffStyle &&
    previous.rowActions === next.rowActions &&
    previous.runningAction === next.runningAction &&
    previous.isChangeRunning === next.isChangeRunning &&
    previous.onToggle === next.onToggle &&
    previous.onViewFile === next.onViewFile &&
    previous.fileComments === next.fileComments &&
    previous.annotationState === next.annotationState &&
    previous.onAnnotationAction === next.onAnnotationAction &&
    areFileRowsEqual(previous.row, next.row),
);
