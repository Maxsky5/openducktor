import { ImageFilePreview } from "../file-preview/image-file-preview";
import { MediaFilePreview } from "../file-preview/media-file-preview";
import { IsolatedHtmlPreview } from "../file-preview/isolated-html-preview";
import type { RunnerId, WorkspaceTextFileReadResult } from "@openducktor/contracts";
import type { EditorFocus } from "@/types/editor-focus";
import { type ReactElement, type RefObject, useCallback, useMemo, useState } from "react";
import TaskDescriptionEditor from "../task-description-editor/task-description-editor";
import { LocalImageRunnerContext } from "@openducktor/frontend-core/queries/local-image-runner";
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
  active: boolean;
  previewHtml: boolean;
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
  active,
  previewHtml,
  hasPendingDiscard,
  editorRef,
  takeFocusOnOpen,
}: FilePreviewBodyProps): ReactElement {
  if (message !== null) {
    return <FilePreviewState message={message} />;
  }
  if (!snapshot) return <FilePreviewState message="No file selected." />;
  const fileId = taskExecutionSelectedFileKey(snapshot.selectedFile);
  if (snapshot.result.kind === "media") {
    return (
      <MediaFilePreview
        key={`${fileId}:${snapshot.result.revision}:${snapshot.result.streamId}`}
        result={snapshot.result}
        active={active}
      />
    );
  }
  if (snapshot.result.kind === "image") {
    return (
      <ImageFilePreview key={`${fileId}:${snapshot.result.revision}`} result={snapshot.result} />
    );
  }
  if (snapshot.result.kind === "unsupported")
    return <FilePreviewState message={snapshot.result.message} />;
  if (!snapshot.codeViewFile) {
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
  return (
    <div className="relative h-full">
      <div className={previewHtml ? "hidden" : "h-full"}>
        <TaskExecutionFileCodeView
          key={fileId}
          file={snapshot.codeViewFile}
          editable={editable}
          version={editable ? (editor.session?.version ?? 0) + 1 : 0}
          editorRef={editorRef}
          takeFocusOnOpen={takeFocusOnOpen}
          onItemEditChange={editor.onItemEditChange}
        />
      </div>
      <HtmlPreviewPane
        key={fileId}
        name={snapshot.selectedFile.relativePath}
        visible={previewHtml}
        draft={editor.draftContents}
      />
    </div>
  );
}

function HtmlPreviewPane({
  visible,
  draft,
  name,
}: {
  visible: boolean;
  draft: string;
  name: string;
}) {
  // Keep the page alive in Source without running edits until the user previews them.
  const [html, setHtml] = useState<string | null>(visible ? draft : null);
  if (visible && html !== draft) setHtml(draft);
  if (html === null) return null;
  return (
    <div
      className={visible ? "absolute inset-0" : "invisible absolute inset-0"}
      aria-hidden={!visible}
      inert={!visible}
    >
      <IsolatedHtmlPreview name={name} html={html} />
    </div>
  );
}

const EMPTY_UPLOADS: [] = [];
const EMPTY_PREVIEWS = new Map<string, string>();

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
      <LocalImageRunnerContext value={runnerId}>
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
      </LocalImageRunnerContext>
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
