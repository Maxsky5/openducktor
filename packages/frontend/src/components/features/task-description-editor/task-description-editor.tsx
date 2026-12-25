import type { TaskAssetStageResult } from "@openducktor/contracts";
import { AlertCircle, Code2, Eye, Info } from "lucide-react";
import { type ReactElement, type Ref, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createCachedLoader, createLazyView } from "@/lib/lazy-view";
import type { EditorFocus } from "@/types/editor-focus";
import { Button } from "@/components/ui/button";
import type { IssueImageContext } from "@/components/features/issue-source/github-issue-image";
import type { MarkdownImageSource } from "@/components/ui/markdown-host-image-kind";
import { TaskDescriptionEditorLoading } from "./task-description-editor-loading";
import { splitTaskDescriptionFrontMatter } from "@openducktor/frontend-core/tasks/description/task-description-front-matter";
import { TaskDescriptionMarkdownPreview } from "./task-description-markdown-preview";
import { TaskDescriptionMarkdownSource } from "./task-description-markdown-source";
import type { VisualMarkdownCompatibility } from "./task-description-markdown-compatibility";
import type { TaskDescriptionAssetUpload } from "@openducktor/frontend-core/tasks/description/use-task-description-asset-draft";

const markdownLoader = createCachedLoader(
  "Visual editor Markdown check",
  () => import("./task-description-markdown"),
);
const visualEditorLoader = createCachedLoader(
  "Visual editor",
  () => import("./task-description-visual-editor"),
);
const TaskDescriptionVisualEditor = createLazyView(visualEditorLoader);

/** Loads the code of Visual mode before a form shows its description. */
export const preloadVisualEditor = (): void => {
  markdownLoader.preload();
  visualEditorLoader.preload();
};

/** The check of a text when the code of Visual mode is ready, so the editor shows at once. */
const readyCompatibility = (markdown: string): VisualMarkdownCompatibility | null =>
  visualEditorLoader.loaded()
    ? (markdownLoader.loaded()?.assessVisualMarkdownCompatibility(markdown) ?? null)
    : null;

type TaskDescriptionEditorProps = {
  markdown: string;
  disabled: boolean;
  workspaceId: string | null;
  taskId: string | null;
  issueImageContext?: IssueImageContext | undefined;
  /** Images that the host of the editor loads, such as the local images of a Markdown file. */
  imageSource?: MarkdownImageSource | undefined;
  editorRef?: Ref<EditorFocus> | undefined;
  onChange(markdown: string): void;
  onUpload?: ((file: File) => Promise<TaskAssetStageResult>) | undefined;
  uploads: TaskDescriptionAssetUpload[];
  previews: ReadonlyMap<string, string>;
};

function useVisualMarkdownCompatibility(markdown: string, mode: "auto" | "visual" | "markdown") {
  const [state, setState] = useState<{
    markdown: string;
    result: VisualMarkdownCompatibility | null;
  }>(() => ({ markdown, result: readyCompatibility(markdown) }));
  const lastVisualChange = useRef<string | null>(null);
  const isCurrent = state.markdown === markdown && state.result !== null;

  // The effect runs an async check of the text and stores its result with the text it covers.
  // react-doctor-disable-next-line react-doctor/no-derived-state-effect
  useEffect(() => {
    if (lastVisualChange.current === markdown) {
      lastVisualChange.current = null;
      // The state keys the check result by the text that it covers, so it is not a copy of a prop.
      // react-doctor-disable-next-line react-doctor/no-derived-state
      setState({ markdown, result: { compatible: true } });
      return;
    }
    if (mode === "markdown" || isCurrent) return;
    let active = true;
    // A null result marks the check of this text as pending.
    // react-doctor-disable-next-line react-doctor/no-derived-state
    setState({ markdown, result: null });
    void (async () => {
      try {
        const [{ assessVisualMarkdownCompatibility }] = await Promise.all([
          markdownLoader.load(),
          visualEditorLoader.load(),
        ]);
        const result = assessVisualMarkdownCompatibility(markdown);
        if (active) setState({ markdown, result });
      } catch {
        if (active) {
          setState({
            markdown,
            result: {
              compatible: false,
              reason:
                "Visual mode could not load its Markdown compatibility check. Keep editing in Markdown mode and retry after reloading the app.",
            },
          });
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [isCurrent, markdown, mode]);

  const compatibility: VisualMarkdownCompatibility | null =
    lastVisualChange.current === markdown
      ? { compatible: true }
      : state.markdown === markdown
        ? state.result
        : null;
  return {
    compatibility,
    markVisualChange: (value: string) => {
      lastVisualChange.current = value;
    },
  };
}

/** Visual mode shows a read-only preview of a text that the visual editor cannot keep intact. */
function descriptionEditorMode(
  mode: "auto" | "visual" | "markdown",
  compatibility: VisualMarkdownCompatibility | null,
): "loading" | "markdown" | "visual" | "preview" {
  if (mode === "markdown") return "markdown";
  if (compatibility === null) return "loading";
  return compatibility.compatible ? "visual" : "preview";
}

/** Why Visual mode cannot edit the text. The preview is read-only, so the alert says so too. */
function VisualModeGateAlert({
  message,
  preview,
}: {
  message: string;
  preview: boolean;
}): ReactElement {
  return (
    <div
      className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-warning-border dark:bg-warning-surface dark:text-amber-200"
      role="alert"
      aria-label="Visual mode compatibility error"
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0" />
      <span>{preview ? `This preview is read-only. ${message}` : message}</span>
    </div>
  );
}

function TaskDescriptionEditorSession({
  markdown,
  disabled,
  workspaceId,
  taskId,
  issueImageContext,
  imageSource,
  editorRef,
  onChange,
  onUpload,
  uploads,
  previews,
}: TaskDescriptionEditorProps): ReactElement {
  const [mode, setMode] = useState<"auto" | "visual" | "markdown">("auto");
  const { compatibility, markVisualChange } = useVisualMarkdownCompatibility(markdown, mode);
  const frontMatter = splitTaskDescriptionFrontMatter(markdown);
  const renderContext = useMemo(
    () => (workspaceId && taskId ? { workspaceId, taskId, scope: "description" as const } : null),
    [taskId, workspaceId],
  );

  const visualAllowed = compatibility?.compatible === true;
  const effectiveMode = descriptionEditorMode(mode, compatibility);
  const checkingVisual = effectiveMode === "loading";
  const effectiveGateMessage =
    compatibility && !compatibility.compatible ? compatibility.reason : null;

  // A text that is not checked yet, or that the editor cannot keep, gets its check and then the
  // editor or the preview.
  const enterVisualMode = (): void => {
    setMode(visualAllowed ? "visual" : "auto");
  };

  const stageImage = onUpload
    ? async (file: File): Promise<TaskAssetStageResult> => {
        if (!workspaceId) {
          throw new Error("Select a workspace before adding task images.");
        }
        return onUpload(file);
      }
    : undefined;

  const hasPreservedFrontMatter = frontMatter.kind === "valid";
  const visualBody = frontMatter.kind === "valid" ? frontMatter.body : markdown;
  const preservedPrefix = frontMatter.kind === "valid" ? frontMatter.raw : "";
  let editorContent: ReactElement;
  if (effectiveMode === "loading") {
    editorContent = <TaskDescriptionEditorLoading />;
  } else if (effectiveMode === "visual") {
    editorContent = (
      <Suspense fallback={<TaskDescriptionEditorLoading />}>
        <TaskDescriptionVisualEditor
          body={visualBody}
          disabled={disabled}
          frontMatter={preservedPrefix}
          onChange={(nextMarkdown) => {
            markVisualChange(nextMarkdown);
            onChange(nextMarkdown);
          }}
          onUpload={stageImage}
          uploads={uploads}
          previews={previews}
          renderContext={renderContext}
          issueImageContext={issueImageContext}
          imageSource={imageSource}
          editorRef={editorRef}
        />
      </Suspense>
    );
  } else if (effectiveMode === "preview") {
    editorContent = (
      <TaskDescriptionMarkdownPreview
        markdown={markdown}
        renderContext={renderContext}
        imageSource={imageSource}
        issueImageContext={issueImageContext}
        previews={previews}
      />
    );
  } else {
    editorContent = (
      <TaskDescriptionMarkdownSource
        markdown={markdown}
        onChange={onChange}
        onUpload={stageImage}
        disabled={disabled}
        onEdit={() => setMode("markdown")}
        uploads={uploads}
        editorRef={editorRef}
      />
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-border bg-muted/30 p-0.5">
          <Button
            type="button"
            size="sm"
            variant={effectiveMode === "markdown" ? "ghost" : "secondary"}
            className="h-8 gap-1.5"
            onClick={enterVisualMode}
            disabled={checkingVisual}
          >
            <Eye className="size-3.5" /> Visual
          </Button>
          <Button
            type="button"
            size="sm"
            variant={effectiveMode === "markdown" ? "secondary" : "ghost"}
            className="h-8 gap-1.5"
            onClick={() => setMode("markdown")}
          >
            <Code2 className="size-3.5" /> Markdown
          </Button>
        </div>
        {hasPreservedFrontMatter ? (
          <span className="rounded-md border border-border bg-muted px-2 py-1 text-xs text-muted-foreground">
            Front matter preserved · edit in Markdown mode
          </span>
        ) : null}
      </div>

      {effectiveGateMessage ? (
        <VisualModeGateAlert message={effectiveGateMessage} preview={effectiveMode === "preview"} />
      ) : null}

      {editorContent}

      {uploads.length > 0 ? (
        <ul className="space-y-1 text-xs" aria-label="Description image uploads">
          {uploads.map((upload) => (
            <li
              key={upload.id}
              className={upload.status === "error" ? "text-destructive" : "text-muted-foreground"}
              role={upload.status === "error" ? "alert" : "status"}
            >
              {upload.status === "uploading"
                ? `Uploading ${upload.fileName}…`
                : `${upload.fileName}: ${upload.error ?? "Upload failed."}`}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        Visual mode supports common and extended Markdown. Rich edits can standardize source
        formatting; use Markdown mode for exact source control.
      </p>
    </div>
  );
}

export default function TaskDescriptionEditor(props: TaskDescriptionEditorProps): ReactElement {
  const identity = `${props.workspaceId ?? "no-workspace"}:${props.taskId ?? "new-task"}`;
  return <TaskDescriptionEditorSession key={identity} {...props} />;
}
