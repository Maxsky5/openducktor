import {
  readMarkdownDocument,
  splitCompleteMarkdown,
} from "@/rich-content/markdown/markdown-document";
import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { TASK_DOCUMENT_SECTION_COPY } from "@openducktor/frontend-core/tasks/details/task-details-sheet-model";
import { useTaskDocuments } from "@openducktor/frontend-core/tasks/details/use-task-documents";
import { useCallback, useMemo } from "react";
import { VIEWPORT_MARKDOWN_CHUNK_SIZE } from "@/rich-content/markdown/markdown-chunks";
import { taskDescriptionForReading } from "../presentation/task-document-paint";
import type { ChunkedDocumentSource, DocumentSource, HostDocumentKey } from "./document-rows";
import type { WorkflowDocumentSource } from "./documents-panel-model";

/** The task record has the description. Long descriptions can parse as the list needs them. */
export function useTaskDescriptionSource(
  task: TaskCard,
  workspaceId: string,
  repoPath: string,
): DocumentSource | ChunkedDocumentSource {
  const description = useMemo(
    () => taskDescriptionForReading(task.description),
    [task.description],
  );
  const revision = `${workspaceId}:${task.id}:description`;
  const content = useMemo(() => {
    if (description.length > VIEWPORT_MARKDOWN_CHUNK_SIZE) {
      const chunks = splitCompleteMarkdown(description, revision);
      if (chunks.length > 1) return { chunks, revision };
    }
    const { blocks, definitions } = readMarkdownDocument(description, revision);
    return { blocks, definitions };
  }, [description, revision]);
  const providerId = task.sourceIssue?.providerId ?? null;
  const imageContext = useMemo(
    () => ({
      workspaceId,
      taskId: task.id,
      issue: providerId ? { repoPath, providerId } : null,
    }),
    [providerId, repoPath, task.id, workspaceId],
  );
  return useMemo<DocumentSource | ChunkedDocumentSource>(
    () => ({
      key: "description",
      ...TASK_DOCUMENT_SECTION_COPY.description,
      updatedAt: null,
      exists: description.trim().length > 0,
      isLoading: false,
      error: null,
      ...content,
      imageContext,
      badge: null,
    }),
    [content, description, imageContext],
  );
}

export type TaskDocumentSources = {
  sources: ReadonlyMap<HostDocumentKey, WorkflowDocumentSource>;
  reload: (key: HostDocumentKey) => void;
};

/**
 * The host reads the workflow documents together. The panel parses the selected document.
 */
export function useTaskDocumentSources({
  task,
  workspaceId,
  repoPath,
}: {
  task: TaskCard;
  workspaceId: string;
  repoPath: string;
}): TaskDocumentSources {
  const { documents, reloadDocument } = useTaskDocuments(task, true, { workspaceId, repoPath });
  const sources = useMemo<ReadonlyMap<string, WorkflowDocumentSource>>(
    () =>
      new Map(
        task.taskWorkflow.definition.artifacts.map((artifact) => {
          const payload = documents[artifact.id]!;
          const summary = task.artifactSummary[artifact.id];
          const verdict =
            artifact.kind === "review"
              ? artifact.verdicts.find(({ id }) => id === summary?.verdict)
              : undefined;
          return [
            artifact.id,
            {
              key: artifact.id,
              title: artifact.label,
              empty: `No ${artifact.label.toLowerCase()} saved.`,
              updatedAt: payload.updatedAt ?? summary?.updatedAt ?? null,
              exists: summary?.present === true || payload.markdown.length > 0,
              isLoading: payload.isLoading,
              error: payload.error,
              markdown: payload.loaded ? payload.markdown : null,
              revision: `${repoPath}:${task.id}:${artifact.id}:${payload.updatedAt ?? ""}`,
              badge: verdict
                ? { label: verdict.label, tone: verdict.passes ? "success" : "destructive" }
                : null,
            },
          ];
        }),
      ),
    [task, repoPath, documents],
  );
  const reload = useCallback(
    (key: string) => {
      reloadDocument(key);
    },
    [reloadDocument],
  );
  return { sources, reload };
}
