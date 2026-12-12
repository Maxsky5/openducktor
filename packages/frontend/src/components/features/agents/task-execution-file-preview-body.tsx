import type { RunnerId, WorkspaceTextFileReadResult } from "@openducktor/contracts";
import type { EditorFocus } from "@/types/editor-focus";
import { type ReactElement, type RefObject, useCallback, useMemo, useState } from "react";
import TaskDescriptionEditor from "../task-description-editor/task-description-editor";
import type { MarkdownImageSource } from "@/components/ui/markdown-host-image-kind";
import { isChatLocalDestination } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { MarkdownFileImage } from "./markdown-file-image";
import {
  type TaskExecutionSelectedFile,
  taskExecutionSelectedFileKey,
} from "./task-execution-file-explorer-model";
import {
  TaskExecutionFileCodeView,
  type CodeViewFile,
  type TakeFocusOnOpen,
} from "./task-execution-file-code-view";
import type { useTaskExecutionFileEditor } from "./use-task-execution-file-editor";
import { isMarkdownFile } from "@openducktor/frontend-core/lib/markdown-file";

export type FilePreviewSnapshot = {
  selectedFile: TaskExecutionSelectedFile;
  result: WorkspaceTextFileReadResult;
  codeViewFile: CodeViewFile | null;
};

type FilePreviewBodyProps = {
  runnerId: RunnerId;
  snapshot: FilePreviewSnapshot | null;
  message: string | null;
  editor: Pick<
    ReturnType<typeof useTaskExecutionFileEditor>,
    "draftContents" | "isSaving" | "session" | "onContentsChange" | "onItemEditChange"
  >;
  editable: boolean;
  hasPendingDiscard: boolean;
  editorRef: RefObject<EditorFocus | null>;
  takeFocusOnOpen: TakeFocusOnOpen;
};

export function FilePreviewBody({
  runnerId,
  snapshot,
  message,
  editor,
  editable,
  hasPendingDiscard,
  editorRef,
  takeFocusOnOpen,
}: FilePreviewBodyProps): ReactElement {
  const fileId = snapshot ? taskExecutionSelectedFileKey(snapshot.selectedFile) : null;
  if (message !== null) {
    return <FilePreviewState message={message} />;
  }
  if (snapshot?.result.kind === "image") {
    return (
      <ImageFilePreview key={`${fileId}:${snapshot.result.revision}`} result={snapshot.result} />
    );
  }
  if (snapshot?.result.kind === "text" && isMarkdownFile(snapshot.selectedFile.relativePath)) {
    return (
      <MarkdownFileEditor
        key={`${fileId}:${snapshot.result.revision}`}
        contents={editable ? editor.draftContents : snapshot.result.contents}
        runnerId={runnerId}
        file={snapshot.selectedFile}
        disabled={!editable || hasPendingDiscard || editor.isSaving}
        onChange={editor.onContentsChange}
        editorRef={editorRef}
        takeFocusOnOpen={takeFocusOnOpen}
      />
    );
  }
  if (snapshot?.codeViewFile) {
    return (
      <TaskExecutionFileCodeView
        key={fileId}
        file={snapshot.codeViewFile}
        editable={editable}
        version={editable ? (editor.session?.version ?? 0) + 1 : 0}
        editorRef={editorRef}
        takeFocusOnOpen={takeFocusOnOpen}
        onItemEditChange={editor.onItemEditChange}
      />
    );
  }
  return <FilePreviewState message="No file selected." />;
}

const EMPTY_UPLOADS: [] = [];
const EMPTY_PREVIEWS = new Map<string, string>();

function ImageFilePreview({
  result,
}: {
  result: Extract<WorkspaceTextFileReadResult, { kind: "image" }>;
}): ReactElement {
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <FilePreviewState message="The image could not be displayed. Check that the file is a supported image." />
    );
  return (
    <div className="flex h-full items-center justify-center overflow-auto bg-muted/30 p-4">
      <img
        src={`data:${result.mime};base64,${result.base64}`}
        alt={result.relativePath}
        className="max-h-full max-w-full object-contain"
        onError={() => setFailed(true)}
      />
    </div>
  );
}

function MarkdownFileEditor({
  runnerId,
  contents,
  file,
  disabled,
  onChange,
  editorRef,
  takeFocusOnOpen,
}: {
  runnerId: RunnerId;
  contents: string;
  file: TaskExecutionSelectedFile;
  disabled: boolean;
  onChange(contents: string): void;
  editorRef: RefObject<EditorFocus | null>;
  takeFocusOnOpen: TakeFocusOnOpen;
}): ReactElement {
  const setEditor = useCallback(
    (handle: EditorFocus | null) => {
      editorRef.current = handle;
      if (handle && takeFocusOnOpen("markdown")) handle.focus({ preventScroll: true });
    },
    [editorRef, takeFocusOnOpen],
  );
  const imageSource = useMemo<MarkdownImageSource>(
    () => ({
      handles: isChatLocalDestination,
      Image: ({ src, alt, title }) => (
        <MarkdownFileImage
          runnerId={runnerId}
          file={file}
          src={src}
          alt={alt}
          title={title || undefined}
          className="mx-auto max-h-96 max-w-full rounded object-contain"
        />
      ),
    }),
    [file, runnerId],
  );
  return (
    <div className="h-full overflow-auto p-4">
      <TaskDescriptionEditor
        markdown={contents}
        disabled={disabled}
        workspaceId={null}
        taskId={null}
        uploads={EMPTY_UPLOADS}
        previews={EMPTY_PREVIEWS}
        imageSource={imageSource}
        onChange={onChange}
        editorRef={setEditor}
      />
    </div>
  );
}

function FilePreviewState({ message }: { message: string }): ReactElement {
  return (
    <div className="flex h-full min-h-0 items-center justify-center px-4 py-6 text-center text-sm text-muted-foreground">
      {message}
    </div>
  );
}
