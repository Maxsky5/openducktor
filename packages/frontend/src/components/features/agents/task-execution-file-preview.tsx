import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import { ShortcutScope } from "@/features/shortcuts/shortcut-controls";

import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import type {
  RunnerId,
  WorkspaceFileScope,
  WorkspaceSessionRefInput,
  WorkspaceTextFileReadResult,
} from "@openducktor/contracts";
import { type FileContents, getFiletypeFromFileName } from "@pierre/diffs";
import type { EditorFocus } from "@/types/editor-focus";
import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Check, CodeXml, Eye, LoaderCircle, X } from "lucide-react";
import {
  memo,
  type ReactElement,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { Button } from "@/components/ui/button";
import { FileTypeIcon } from "@/components/ui/file-type-icon";
import {
  DIALOG_PADDED_BODY_CLASS_NAME,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { workspaceFilePreviewQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import {
  taskExecutionFileDisplayPath,
  type TaskExecutionSelectedFile,
  taskExecutionSelectedFileKey,
} from "./task-execution-file-explorer-model";
import { useWorkerPool } from "./task-execution-file-preview-pierre";
import { FilePreviewBody, type FilePreviewSnapshot } from "./task-execution-file-preview-body";
import { useTaskExecutionFileEditor } from "./use-task-execution-file-editor";
import { FileDiscardDialog } from "@/features/file-tabs/file-discard-dialog";
import type { FileEditorStore } from "./file-preview/file-editor-state";
import type { TakeFocusOnOpen } from "./task-execution-file-code-view";
import { isMarkdownFile } from "@openducktor/frontend-core/lib/markdown-file";
import { FileHeaderActions } from "@/features/file-actions/file-header-actions";
import {
  type FileActionTarget,
  fileActionTarget,
  fileReadScope,
} from "@/features/file-actions/file-action-target";

/** The question about unsaved edits before an action of the owner of the view. */
export type FilePreviewLeave = {
  hasPendingDiscard: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
};

/** A view whose owner selects its file and asks about unsaved edits itself. */
export type TaskExecutionSelectedFilePreviewModel = {
  selectedFile: TaskExecutionSelectedFile | null;
  preservePreviousSnapshot: boolean;
  onClose: () => void;
  leave: FilePreviewLeave;
};

type TaskExecutionSelectedFilePreviewProps = {
  /** The runner that reads and saves the file. */
  runnerId: RunnerId;
  selectedFile: TaskExecutionSelectedFile | null;
  /** The view shows the old file until the next file is ready. */
  preservePreviousSnapshot: boolean;
  /** Without it, the view has no close button, and Escape does not close it. */
  onClose?: (() => void) | undefined;
  /** Without it, the owner asks about unsaved edits outside the view. */
  leave?: FilePreviewLeave | undefined;
  onFileSaved(): void;
  branch?: string | null;
  requireBranch?: boolean;
  /** A chat sends its session with reads and saves under its directory. */
  workspaceSession?: WorkspaceSessionRefInput | undefined;
  archiveDraftRef?: { current: ArchiveFileDraft | null };
  /** Reads the file while true. A hidden view keeps its state and reads again when it shows. */
  isActive?: boolean;
  /**
   * The editor state of the file, outside the view. Other views of the file share it, and the
   * owner reads the leave policy from it.
   */
  store: FileEditorStore;
  /**
   * Moves keyboard focus into the view for each new request. Without it, the editor takes focus
   * when it opens.
   */
  focus?: { request: number; onDone: () => void } | undefined;
  /** The surface of the view. A panel tab gives the panel surface. */
  surface?: "card" | "panel";
};

const SURFACE_CLASS = { card: "bg-card", panel: "bg-panel" } as const;

export const TaskExecutionSelectedFilePreview = memo(function TaskExecutionSelectedFilePreview({
  selectedFile,
  preservePreviousSnapshot,
  onClose,
  leave,
  onFileSaved,
  branch = null,
  requireBranch = false,
  workspaceSession,
  archiveDraftRef,
  isActive = true,
  store,
  focus,
  surface = "card",
  runnerId,
}: TaskExecutionSelectedFilePreviewProps): ReactElement | null {
  // The last ready file, which the view keeps while the next file loads.
  const [retainedSnapshot, setRetainedSnapshot] = useState<FilePreviewSnapshot | null>(null);
  const root = useRef<HTMLElement>(null);
  const editorRef = useRef<EditorFocus | null>(null);
  const { fileScope, query } = useSelectedFileQuery(
    runnerId,
    selectedFile,
    workspaceSession,
    isActive,
  );
  const {
    data: fileData,
    error: fileError,
    isError: isFileError,
    isFetching: isFileFetching,
    isLoading: isFileLoading,
  } = query;
  const currentSnapshot = useMemo<FilePreviewSnapshot | null>(() => {
    if (!selectedFile || !resultBelongsToSelectedFile(fileData, selectedFile)) {
      return null;
    }
    return createFilePreviewSnapshot(selectedFile, fileData);
  }, [fileData, selectedFile]);
  const isCurrentHighlightReady = useFileHighlightReady(
    currentSnapshot?.codeViewFile?.file ?? null,
  );
  const isCurrentSnapshotReady =
    currentSnapshot !== null && (currentSnapshot.codeViewFile === null || isCurrentHighlightReady);
  const readyCurrentSnapshot = isCurrentSnapshotReady ? currentSnapshot : null;
  const readyTextResult =
    readyCurrentSnapshot?.result.kind === "text" ? readyCurrentSnapshot.result : null;
  const editor = useTaskExecutionFileEditor({
    runnerId,
    selectedFile,
    readyResult: readyTextResult,
    branch: selectedFile?.access === "local" ? null : branch,
    requireBranch: selectedFile?.access === "local" ? false : requireBranch,
    scope: fileScope,
    archiveDraftRef,
    workspaceSession,
    store,
    onFileSaved,
  });
  const hasPendingDiscard = leave?.hasPendingDiscard ?? false;
  const currentEditorSnapshot = useMemo(
    () =>
      createEditorSnapshot({
        selectedFile,
        editor: { session: editor.session, isDirty: editor.isDirty, isSaving: editor.isSaving },
        isFileError,
        readyCurrentSnapshot,
        isEditorAttached: editorRef.current !== null,
      }),
    [
      editor.isDirty,
      editor.isSaving,
      editor.session,
      isFileError,
      readyCurrentSnapshot,
      selectedFile,
    ],
  );
  const {
    visibleSnapshot,
    isSwitchingFiles,
    hasActiveEditorSession,
    isLoading,
    message,
    readError,
  } = resolveFilePreviewPresentation({
    selectedFile,
    currentEditorSnapshot,
    currentSnapshot,
    retainedSnapshot,
    preservePreviousSnapshot,
    isFileFetching,
    isCurrentSnapshotReady,
    editor,
    isFileError,
    isFileLoading,
    fileError,
  });
  useLayoutEffect(() => {
    if (!selectedFile) {
      setRetainedSnapshot(null);
      return;
    }
    if (isCurrentSnapshotReady && currentSnapshot) {
      setRetainedSnapshot((previous) => {
        if (
          previous?.result === currentSnapshot.result &&
          taskExecutionSelectedFileKey(previous.selectedFile) ===
            taskExecutionSelectedFileKey(currentSnapshot.selectedFile)
        ) {
          return previous;
        }
        return currentSnapshot;
      });
    }
  }, [currentSnapshot, isCurrentSnapshotReady, selectedFile]);

  const htmlView = useHtmlFileView(hasActiveEditorSession ? selectedFile : null);
  const takeFocusOnOpen = useFocusRequest({
    previewHtml: htmlView.previewHtml,
    focus,
    isActive,
    isLoading,
    isSwitchingFiles,
    message,
    snapshot: visibleSnapshot,
    root,
    editorRef,
  });

  const handlePreviewShortcut = useFilePreviewShortcut({
    editor,
    hasActiveEditorSession,
    hasPendingDiscard,
    onClose,
  });

  const saveState = resolveFilePreviewSaveState({
    hasSession: hasActiveEditorSession,
    isSwitchingFiles,
    isDirty: editor.isDirty,
    isSaving: editor.isSaving,
    hasStaleConflict: editor.hasStaleConflict,
  });
  const shortcutOwner = useLocalShortcuts(root, [
    {
      id: "file-save" as const,
      ownsInput: true,
      run: () => {
        void editor.save();
      },
      disabledReason: saveState === "dirty" ? null : "No editable changes to save.",
    },
  ]);
  const { actionTarget, saveFile } = useFileHeaderInputs({
    runnerId,
    selectedFile,
    // While the next file loads, the header keeps the file that the view still shows.
    shownFile: isSwitchingFiles ? visibleSnapshot?.selectedFile : undefined,
    workspaceSession,
    save: editor.save,
  });
  if (!actionTarget) {
    return null;
  }

  const displayPath = taskExecutionFileDisplayPath(actionTarget.file);
  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <section
        ref={root}
        tabIndex={-1}
        className={cn("flex h-full min-h-0 flex-col outline-none", SURFACE_CLASS[surface])}
        aria-label="Selected file preview"
        aria-busy={isSwitchingFiles}
        onKeyDown={handlePreviewShortcut}
      >
        <FilePreviewHeader
          actionTarget={actionTarget}
          relativePath={displayPath}
          htmlMode={htmlView.mode}
          onHtmlModeChange={htmlView.changeMode}
          saveState={saveState}
          onSave={saveFile}
          onClose={onClose}
        />
        <FileErrorBanner
          saveError={editor.saveError}
          readError={readError}
          canReview={editor.canReviewConflict}
          isReviewingConflict={editor.isReviewingConflict}
          onReview={() => void editor.reviewLatestVersion()}
        />
        <div className="min-h-0 flex-1 overflow-hidden">
          <FilePreviewBody
            runnerId={runnerId}
            snapshot={visibleSnapshot}
            message={message}
            editor={editor}
            editable={hasActiveEditorSession}
            active={isActive && !isSwitchingFiles}
            previewHtml={htmlView.previewHtml}
            hasPendingDiscard={hasPendingDiscard}
            editorRef={editorRef}
            takeFocusOnOpen={takeFocusOnOpen}
          />
        </div>
        <FilePreviewLeaveDialog leave={leave} editorRef={editorRef} />
        <FileConflictReviewDialog
          result={editor.conflictReview}
          onClose={editor.closeConflictReview}
          onAccept={editor.acceptLatestBaseline}
          onReturnFocus={() => editorRef.current?.focus({ preventScroll: true })}
        />
      </section>
    </ShortcutScope>
  );
});

function useSelectedFileQuery(
  runnerId: RunnerId,
  selectedFile: TaskExecutionSelectedFile | null,
  workspaceSession: WorkspaceSessionRefInput | undefined,
  isActive: boolean,
) {
  // An explicitly opened local file is outside the chat directory.
  const access = selectedFile?.access;
  const fileScope = useMemo(
    (): WorkspaceFileScope | undefined => fileReadScope(access, workspaceSession),
    [access, workspaceSession],
  );
  const query = useQuery({
    ...workspaceFilePreviewQueryOptions(
      runnerId,
      selectedFile?.rootPath ?? "__inactive_file_preview__",
      selectedFile?.relativePath ?? "__inactive_file_preview__",
      fileScope,
      { mediaPreview: true },
    ),
    enabled: selectedFile !== null && isActive,
  });
  return { fileScope, query };
}

function useHtmlFileView(selectedFile: TaskExecutionSelectedFile | null) {
  const htmlFile =
    selectedFile && /\.html?$/i.test(selectedFile.relativePath)
      ? taskExecutionSelectedFileKey(selectedFile)
      : null;
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewHtml = htmlFile !== null && previewId === htmlFile;
  if (previewId && !previewHtml) setPreviewId(null);
  const mode = previewHtml ? "preview" : "source";
  return {
    previewHtml,
    mode: htmlFile ? mode : null,
    changeMode: (next: "source" | "preview") => setPreviewId(next === "preview" ? htmlFile : null),
  } as const;
}

/** The question about unsaved edits of an owner that asks inside the view. */
function FilePreviewLeaveDialog({
  leave,
  editorRef,
}: {
  leave: FilePreviewLeave | undefined;
  editorRef: RefObject<EditorFocus | null>;
}): ReactElement | null {
  if (!leave) return null;
  return (
    <FileDiscardDialog
      open={leave.hasPendingDiscard}
      onKeepEditing={leave.onKeepEditing}
      onDiscard={leave.onDiscard}
      onReturnFocus={() => editorRef.current?.focus({ preventScroll: true })}
    />
  );
}

/**
 * Moves keyboard focus into the view for each new focus request: into the editor when the file
 * opens as text, else onto the view. An editor that opens later takes the focus when it opens.
 * It returns `takeFocusOnOpen`, which an editor calls when it opens.
 */
function useFocusRequest({
  previewHtml,
  focus,
  isActive,
  isLoading,
  isSwitchingFiles,
  message,
  snapshot,
  root,
  editorRef,
}: {
  previewHtml: boolean;
  focus: TaskExecutionSelectedFilePreviewProps["focus"];
  isActive: boolean;
  /** The view waits for the first read of its file, so it has nothing to focus yet. */
  isLoading: boolean;
  /** A replaced preview shows its previous file until the selected file opens. */
  isSwitchingFiles: boolean;
  /** The text that the view shows in place of the file, such as a read error. */
  message: string | null;
  snapshot: FilePreviewSnapshot | null;
  root: RefObject<HTMLElement | null>;
  editorRef: RefObject<EditorFocus | null>;
}): TakeFocusOnOpen {
  const request = focus?.request ?? 0;
  const onDone = focus?.onDone;
  const isContentReady = !isLoading && !isSwitchingFiles && (message !== null || snapshot !== null);
  const expectsEditor = !previewHtml && message === null && snapshot?.result.kind === "text";
  const pending = useRef(false);
  useEffect(() => {
    pending.current = false;
    if (request === 0 || !onDone || !isActive || !isContentReady) return;
    const editor = editorRef.current;
    if (editor && expectsEditor) {
      editor.focus({ preventScroll: true });
      onDone();
    } else if (expectsEditor) {
      pending.current = true;
    } else {
      root.current?.focus({ preventScroll: true });
      onDone();
    }
  }, [editorRef, expectsEditor, isActive, isContentReady, onDone, request, root]);
  const latestFocus = useRef(focus);
  useLayoutEffect(() => {
    latestFocus.current = focus;
  });
  // Stable, so the editor options of the code view keep their identity.
  return useCallback<TakeFocusOnOpen>((editor) => {
    const current = latestFocus.current;
    if (!current) return editor === "code";
    if (!pending.current) return false;
    pending.current = false;
    current.onDone();
    return true;
  }, []);
}

const CODE_VIEW_NUMBER_COLUMN_PADDING = 1.25;
const numberColumnWidth = (value: string): string => {
  let lineCount = 1;
  for (let index = 0; index < value.length; index += 1) {
    const characterCode = value.charCodeAt(index);
    if (characterCode === 10) {
      lineCount += 1;
    }
  }
  return `${String(lineCount).length + CODE_VIEW_NUMBER_COLUMN_PADDING}ch`;
};

/**
 * A draft that a view opens keeps the revision of its file but has other text, so it gets its own
 * highlight cache key. One key stays with one draft text.
 */
const draftTextKeys = new WeakMap<WorkspaceTextFileReadResult, number>();
let lastDraftTextKey = 0;
const draftTextKey = (source: WorkspaceTextFileReadResult): number => {
  let key = draftTextKeys.get(source);
  if (key === undefined) {
    lastDraftTextKey += 1;
    key = lastDraftTextKey;
    draftTextKeys.set(source, key);
  }
  return key;
};

const createFilePreviewSnapshot = (
  selectedFile: TaskExecutionSelectedFile,
  result: WorkspaceTextFileReadResult,
  draftKey?: number,
): FilePreviewSnapshot => {
  if (result.kind !== "text" || isMarkdownFile(selectedFile.relativePath)) {
    return { selectedFile, result, codeViewFile: null };
  }

  const id = taskExecutionSelectedFileKey(selectedFile);
  const language = getFiletypeFromFileName(selectedFile.relativePath);
  return {
    selectedFile,
    result,
    codeViewFile: {
      id,
      file: {
        name: selectedFile.relativePath,
        contents: result.contents,
        lang: language,
        cacheKey: JSON.stringify(
          draftKey === undefined ? [id, result.revision] : [id, result.revision, draftKey],
        ),
      },
      numberColumnWidth: numberColumnWidth(result.contents),
    },
  };
};

const useFileHighlightReady = (file: FileContents | null): boolean => {
  const workerPool = useWorkerPool();
  const requiresHighlight = file !== null && file.lang !== "text";
  const subscribeToHighlightCache = useCallback(
    (onStoreChange: () => void) => {
      if (workerPool == null || file == null || !requiresHighlight) {
        return () => undefined;
      }
      return workerPool.subscribeToStatChanges(onStoreChange);
    },
    [file, requiresHighlight, workerPool],
  );
  const getHighlightCacheSnapshot = useCallback(
    () =>
      workerPool == null ||
      file == null ||
      !requiresHighlight ||
      workerPool.getFileResultCache(file) != null,
    [file, requiresHighlight, workerPool],
  );
  const isHighlightReady = useSyncExternalStore(
    subscribeToHighlightCache,
    getHighlightCacheSnapshot,
    () => false,
  );

  useEffect(() => {
    if (workerPool == null || file == null || !requiresHighlight || isHighlightReady) {
      return;
    }
    workerPool.primeFileHighlightCache(file);
  }, [file, isHighlightReady, requiresHighlight, workerPool]);

  return isHighlightReady;
};

function FileConflictReviewDialog({
  result,
  onClose,
  onAccept,
  onReturnFocus,
}: {
  result: Extract<WorkspaceTextFileReadResult, { kind: "text" }> | null;
  onClose: () => void;
  onAccept: () => void;
  onReturnFocus: () => void;
}): ReactElement {
  return (
    <Dialog open={result !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Review latest file</DialogTitle>
          <DialogDescription>
            Review the file as it is on disk. Your draft stays the same. If you allow it, your next
            save will replace this version with your draft.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className={DIALOG_PADDED_BODY_CLASS_NAME}>
          <section aria-label="Latest file contents">
            <pre className="max-h-72 overflow-auto rounded-md border border-border bg-muted p-3 text-xs text-foreground">
              {result?.contents}
            </pre>
          </section>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Keep editing
          </Button>
          <Button type="button" onClick={onAccept}>
            <Check data-icon="inline-start" />
            Allow overwrite on save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type FilePreviewSaveState = "unavailable" | "clean" | "dirty" | "saving" | "blocked";

const resolveFilePreviewSaveState = ({
  hasSession,
  isSwitchingFiles,
  isDirty,
  isSaving,
  hasStaleConflict,
}: {
  hasSession: boolean;
  isSwitchingFiles: boolean;
  isDirty: boolean;
  isSaving: boolean;
  hasStaleConflict: boolean;
}): FilePreviewSaveState => {
  if (!hasSession || isSwitchingFiles) return "unavailable";
  if (isSaving) return "saving";
  if (!isDirty) return "clean";
  if (hasStaleConflict) return "blocked";
  return "dirty";
};

/**
 * The inputs of the file header actions. The preview renders again on each keystroke, and these
 * stay the same object, so the header actions do not render with it.
 */
function useFileHeaderInputs({
  runnerId,
  selectedFile,
  shownFile,
  workspaceSession,
  save,
}: {
  runnerId: RunnerId;
  selectedFile: TaskExecutionSelectedFile | null;
  shownFile: TaskExecutionSelectedFile | undefined;
  workspaceSession: WorkspaceSessionRefInput | undefined;
  save: () => Promise<void>;
}) {
  // No selected file shows no view, also while a previous file is still on screen.
  const file = selectedFile && (shownFile ?? selectedFile);
  const actionTarget = useMemo(
    () => (file ? fileActionTarget(runnerId, file, workspaceSession) : null),
    [file, runnerId, workspaceSession],
  );
  const saveFile = useCallback(() => void save(), [save]);
  return { actionTarget, saveFile };
}

function FilePreviewHeader({
  actionTarget,
  htmlMode,
  onHtmlModeChange,
  relativePath,
  saveState,
  onSave,
  onClose,
}: {
  actionTarget: FileActionTarget;
  htmlMode: "source" | "preview" | null;
  onHtmlModeChange: (mode: "source" | "preview") => void;
  relativePath: string;
  saveState: FilePreviewSaveState;
  onSave: () => void;
  onClose: (() => void) | undefined;
}): ReactElement {
  const isAvailable = saveState !== "unavailable";
  const showsUnsavedIndicator = isAvailable && saveState !== "clean";
  const save = useMemo(
    () =>
      isAvailable && !htmlMode
        ? { disabled: saveState !== "dirty", isSaving: saveState === "saving", onSave }
        : null,
    [htmlMode, isAvailable, onSave, saveState],
  );
  const nameStart = relativePath.lastIndexOf("/") + 1;
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-2.5">
      <FileTypeIcon filePath={relativePath} className="size-4 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span title={relativePath} className="flex min-w-0 items-baseline text-xs">
          {nameStart > 0 && (
            <span dir="rtl" className="truncate text-muted-foreground">
              <bdi dir="ltr">{relativePath.slice(0, nameStart)}</bdi>
            </span>
          )}
          <span className="max-w-full shrink-0 truncate font-medium">
            {relativePath.slice(nameStart)}
          </span>
        </span>
        {showsUnsavedIndicator ? (
          <span
            className="size-2 shrink-0 rounded-full bg-foreground"
            role="status"
            aria-label="Unsaved changes"
            title="Unsaved changes"
          />
        ) : null}
      </div>
      {htmlMode && (
        <ToggleTabs
          aria-label="HTML view"
          className="h-7 shrink-0 p-0.5"
          value={htmlMode}
          onValueChange={onHtmlModeChange}
        >
          <ToggleTabsItem
            className="w-8 px-0"
            value="source"
            aria-label="Source"
            title="Show HTML source"
          >
            <CodeXml className="size-4" aria-hidden="true" />
          </ToggleTabsItem>
          <ToggleTabsItem
            className="w-8 px-0"
            value="preview"
            aria-label="Preview"
            title="Preview HTML"
          >
            <Eye className="size-4" aria-hidden="true" />
          </ToggleTabsItem>
        </ToggleTabs>
      )}
      <FileHeaderActions target={actionTarget} save={save} />
      {onClose ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
          aria-label="Close file preview"
          onClick={onClose}
        >
          <X className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}

function FileErrorBanner({
  saveError,
  readError,
  canReview,
  isReviewingConflict,
  onReview,
}: {
  saveError: string | null;
  readError: string | null;
  canReview: boolean;
  isReviewingConflict: boolean;
  onReview: () => void;
}): ReactElement | null {
  if (!saveError && !readError) return null;
  return (
    <div
      className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2 text-sm text-destructive"
      role="alert"
    >
      <div className="min-w-0 flex-1 space-y-1">
        {readError && readError !== saveError ? <p>{readError}</p> : null}
        {saveError ? <p>{saveError}</p> : null}
      </div>
      {canReview ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isReviewingConflict}
          onClick={onReview}
        >
          {isReviewingConflict ? (
            <LoaderCircle data-icon="inline-start" className="animate-spin" />
          ) : null}
          Review latest version
        </Button>
      ) : null}
    </div>
  );
}

const resultBelongsToSelectedFile = (
  result: WorkspaceTextFileReadResult | undefined,
  selectedFile: TaskExecutionSelectedFile | null,
): result is WorkspaceTextFileReadResult => {
  if (!result || !selectedFile) {
    return false;
  }
  return (
    result.rootPath === selectedFile.rootPath && result.relativePath === selectedFile.relativePath
  );
};

type FilePreviewPresentation = {
  visibleSnapshot: FilePreviewSnapshot | null;
  /** The view waits for the first read of its file. */
  isLoading: boolean;
  isSwitchingFiles: boolean;
  hasActiveEditorSession: boolean;
  message: string | null;
  readError: string | null;
};

function resolveFilePreviewPresentation({
  selectedFile,
  currentEditorSnapshot,
  currentSnapshot,
  retainedSnapshot,
  preservePreviousSnapshot,
  isFileFetching,
  isCurrentSnapshotReady,
  editor,
  isFileError,
  isFileLoading,
  fileError,
}: {
  selectedFile: TaskExecutionSelectedFile | null;
  currentEditorSnapshot: FilePreviewSnapshot | null;
  currentSnapshot: FilePreviewSnapshot | null;
  retainedSnapshot: FilePreviewSnapshot | null;
  preservePreviousSnapshot: boolean;
  isFileFetching: boolean;
  isCurrentSnapshotReady: boolean;
  editor: Pick<ReturnType<typeof useTaskExecutionFileEditor>, "session" | "isDirty" | "isSaving">;
  isFileError: boolean;
  isFileLoading: boolean;
  fileError: unknown;
}): FilePreviewPresentation {
  const visibleSnapshot =
    currentEditorSnapshot ?? (preservePreviousSnapshot ? retainedSnapshot : null);
  const isSwitchingFiles =
    selectedFile !== null &&
    visibleSnapshot !== null &&
    (visibleSnapshot.selectedFile.rootPath !== selectedFile.rootPath ||
      visibleSnapshot.selectedFile.relativePath !== selectedFile.relativePath ||
      visibleSnapshot.selectedFile.access !== selectedFile.access) &&
    (isFileFetching || (!isFileError && !isCurrentSnapshotReady));
  const fileId =
    visibleSnapshot?.result.kind === "text"
      ? taskExecutionSelectedFileKey(visibleSnapshot.selectedFile)
      : null;
  const hasActiveEditorSession =
    fileId !== null &&
    editor.session?.id === fileId &&
    !isSwitchingFiles &&
    (!isFileError || editor.isDirty || editor.isSaving);

  let message: string | null = null;
  const isLoading =
    !(isFileError && !hasActiveEditorSession) &&
    (isFileLoading || !isCurrentSnapshotReady) &&
    !visibleSnapshot;
  if (isFileError && !hasActiveEditorSession) {
    message = errorMessage(fileError);
  } else if (isLoading) {
    message = "Loading file…";
  }
  let readError: string | null = null;
  if (hasActiveEditorSession) {
    if (isFileError) readError = errorMessage(fileError);
    else if (currentSnapshot?.result.kind === "unsupported")
      readError = currentSnapshot.result.message;
  }
  return {
    visibleSnapshot,
    isSwitchingFiles,
    hasActiveEditorSession,
    isLoading,
    message,
    readError,
  };
}

function createEditorSnapshot({
  selectedFile,
  editor,
  isFileError,
  readyCurrentSnapshot,
  isEditorAttached,
}: {
  selectedFile: TaskExecutionSelectedFile | null;
  editor: Pick<ReturnType<typeof useTaskExecutionFileEditor>, "session" | "isDirty" | "isSaving">;
  isFileError: boolean;
  readyCurrentSnapshot: FilePreviewSnapshot | null;
  isEditorAttached: boolean;
}): FilePreviewSnapshot | null {
  if (
    !selectedFile ||
    !editor.session ||
    editor.session.id !== taskExecutionSelectedFileKey(selectedFile)
  ) {
    return readyCurrentSnapshot;
  }
  const mustKeepDraft = editor.isDirty || editor.isSaving;
  const cannotEdit =
    isFileError || (readyCurrentSnapshot !== null && readyCurrentSnapshot.result.kind !== "text");
  if (!mustKeepDraft && cannotEdit) {
    return readyCurrentSnapshot;
  }
  const { source, baseline } = editor.session;
  // A view that opens a draft shows the draft at once, so its editor starts from the draft text.
  const opensDraft = source.contents !== baseline.contents;
  if (opensDraft) return createFilePreviewSnapshot(selectedFile, source, draftTextKey(source));
  const result = isEditorAttached || isMarkdownFile(selectedFile.relativePath) ? source : baseline;
  return createFilePreviewSnapshot(selectedFile, result);
}

function useFilePreviewShortcut({
  editor,
  hasActiveEditorSession,
  hasPendingDiscard,
  onClose,
}: {
  editor: Pick<
    ReturnType<typeof useTaskExecutionFileEditor>,
    "hasStaleConflict" | "isDirty" | "isSaving" | "save"
  >;
  hasActiveEditorSession: boolean;
  hasPendingDiscard: boolean;
  onClose: (() => void) | undefined;
}): (event: ReactKeyboardEvent<HTMLElement>) => void {
  const { hasStaleConflict, isDirty, isSaving, save } = editor;
  return useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      const isSave = event.key.toLowerCase() === "s" && (event.metaKey || event.ctrlKey);
      if (isSave) {
        event.preventDefault();
        if (hasPendingDiscard) return;
        const canSave = hasActiveEditorSession && isDirty && !isSaving && !hasStaleConflict;
        if (canSave) {
          void save();
        }
        return;
      }
      if (!onClose || event.key !== "Escape" || event.defaultPrevented || hasPendingDiscard) {
        return;
      }
      event.preventDefault();
      onClose();
    },
    [hasStaleConflict, hasActiveEditorSession, hasPendingDiscard, isDirty, isSaving, onClose, save],
  );
}
