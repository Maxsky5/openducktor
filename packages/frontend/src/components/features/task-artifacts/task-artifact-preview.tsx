import {
  memo,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { TaskArtifact, TaskAssetRenderContext } from "@openducktor/contracts";
import {
  artifactPreviewKind,
  decodeArtifactText,
} from "@openducktor/frontend-core/tasks/artifacts/artifact-presentation";
import { MarkdownRenderer } from "@/components/ui/markdown-renderer";
import {
  ARTIFACT_SCROLL_ATTRIBUTE,
  ArtifactCitationsContext,
} from "@/features/chat-citations/artifact-citations";
import { CitationSurface } from "@/features/chat-citations/citation-surface";
import type { ChatCitationSource } from "@openducktor/frontend-core/citations/chat-citations";
import { CitationSourceRoot } from "@/features/chat-citations/citation-source-root";
import { cn } from "@/lib/utils";
import { IsolatedHtmlPreview } from "../file-preview/isolated-html-preview";

export type TaskArtifactPreviewProps = {
  artifact: Pick<TaskArtifact, "taskId" | "artifactId" | "code" | "name" | "mediaType">;
  markdownAssetContext?: Omit<TaskAssetRenderContext, "assetId">;
} & ({ bytes: Uint8Array; markdown?: never } | { markdown: string; bytes?: never });

export const TaskArtifactPreview = memo(function TaskArtifactPreview(
  props: TaskArtifactPreviewProps,
) {
  const isHtml = props.artifact.mediaType.toLowerCase() === "text/html";
  const scrollRef = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={scrollRef}
      {...{ [ARTIFACT_SCROLL_ATTRIBUTE]: "" }}
      role={isHtml ? undefined : "region"}
      aria-label={isHtml ? undefined : `${props.artifact.name} preview`}
      tabIndex={isHtml ? undefined : 0}
      className={cn(
        "min-h-0 min-w-0 flex-1",
        isHtml ? "flex flex-col overflow-hidden" : "overflow-auto p-4",
      )}
    >
      <ArtifactCitationSurface artifact={props.artifact} scrollRef={scrollRef} isHtml={isHtml}>
        <PreviewContent
          key={`${props.artifact.taskId}:${props.artifact.artifactId}:${props.artifact.mediaType.toLowerCase()}`}
          {...props}
        />
      </ArtifactCitationSurface>
    </div>
  );
});

/** An artifact next to a task chat, as a surface whose text the user can comment on. */
function ArtifactCitationSurface({
  artifact,
  scrollRef,
  isHtml,
  children,
}: {
  artifact: TaskArtifactPreviewProps["artifact"];
  scrollRef: React.RefObject<HTMLDivElement | null>;
  /** An HTML artifact is not citable. */
  isHtml: boolean;
  children: ReactNode;
}) {
  const citations = use(ArtifactCitationsContext);
  const { taskId, artifactId, code, name } = artifact;
  const sourceOf = useCallback(
    (key: string): ChatCitationSource | null =>
      key === artifactId ? { kind: "artifact", taskId, artifactId, code, name } : null,
    [artifactId, code, name, taskId],
  );
  if (!citations || isHtml) return children;
  return (
    <CitationSurface
      registry={citations.navigator}
      ownerKey={citations.ownerKey}
      containerRef={scrollRef}
      sourceOf={sourceOf}
    >
      {children}
    </CitationSurface>
  );
}

/**
 * The text of an artifact next to a task chat, in a source root: a citation jump marks its
 * passage, and a selection in it can become a citation.
 */
function CitableArtifactText({
  artifactId,
  format,
  value,
  children,
}: {
  artifactId: string;
  format: "markdown" | "text";
  value: string;
  children: ReactNode;
}) {
  const citations = use(ArtifactCitationsContext);
  if (!citations) return children;
  return (
    <CitationSourceRoot
      sourceKey={artifactId}
      content={{ format, value }}
      citable={citations.ownerKey !== null}
      // The comment pins of the passages sit in a gutter before the text.
      className="ml-5"
    >
      {children}
    </CitationSourceRoot>
  );
}

function PreviewContent({
  artifact,
  bytes,
  markdown,
  markdownAssetContext,
}: TaskArtifactPreviewProps) {
  const mediaType = artifact.mediaType.toLowerCase();
  const kind = artifactPreviewKind(mediaType);
  const isText = kind === "markdown" || kind === "text" || kind === "html";
  const text = useMemo(() => {
    if (markdown !== undefined) return { value: markdown };
    if (!isText || !bytes) return null;
    const value = decodeArtifactText(bytes);
    return value === null
      ? { error: "The stored bytes are not valid UTF-8. Download the original file to inspect it." }
      : { value };
  }, [bytes, markdown, isText]);
  if (text && "error" in text) {
    return (
      <p
        role="alert"
        className={cn("text-sm text-destructive", kind === "html" && "min-h-0 overflow-auto p-4")}
      >
        Cannot preview {artifact.name}: {text.error}
      </p>
    );
  }
  if (text && "value" in text) {
    if (kind === "html") return <IsolatedHtmlPreview html={text.value} name={artifact.name} />;
    if (kind === "markdown")
      return (
        <CitableArtifactText artifactId={artifact.artifactId} format="markdown" value={text.value}>
          <MarkdownRenderer
            markdown={text.value}
            variant="document"
            {...(markdownAssetContext ? { taskAssetContext: markdownAssetContext } : {})}
          />
        </CitableArtifactText>
      );
    return (
      <CitableArtifactText artifactId={artifact.artifactId} format="text" value={text.value}>
        <pre className="whitespace-pre-wrap break-words font-mono text-sm">{text.value}</pre>
      </CitableArtifactText>
    );
  }
  if (kind === "image" && bytes)
    return <ImagePreview bytes={bytes} mediaType={mediaType} name={artifact.name} />;
  return (
    <p className="text-sm text-muted-foreground">
      No preview is available for {artifact.mediaType}. Download this artifact to open it.
    </p>
  );
}

function ImagePreview({
  bytes,
  mediaType,
  name,
}: {
  bytes: Uint8Array;
  mediaType: string;
  name: string;
}) {
  const [source, setSource] = useState<{ bytes: Uint8Array; url: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: mediaType }));
    setSource({ bytes, url });
    return () => URL.revokeObjectURL(url);
  }, [bytes, mediaType]);
  const url = source?.bytes === bytes ? source.url : null;
  if (url && failed === url)
    return (
      <p role="alert" className="text-sm text-destructive">
        Cannot preview {name}: the image could not be decoded. Download the original file to inspect
        it.
      </p>
    );
  if (!url)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading image…
      </p>
    );
  return (
    <img
      src={url}
      alt={name}
      className="mx-auto h-auto max-h-full max-w-full object-contain"
      onError={() => setFailed(url)}
    />
  );
}
