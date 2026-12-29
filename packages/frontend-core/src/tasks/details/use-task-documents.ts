import type { WorkspaceRef } from "@openducktor/contracts";
import { useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import type { ResolvedTaskCard } from "@openducktor/workflows";
import { fetchFreshTaskDocumentFromQuery, taskDocumentQueryOptions } from "../../queries/documents";
import type { TaskDocumentPayload } from "../../types/task-documents";

export type TaskDocumentState = {
  markdown: string;
  updatedAt: string | null;
  isLoading: boolean;
  error: string | null;
  loaded: boolean;
};

const toTaskDocumentState = (query: UseQueryResult<TaskDocumentPayload>): TaskDocumentState => ({
  markdown: query.data?.markdown ?? "",
  updatedAt: query.data?.updatedAt ?? null,
  isLoading: query.isFetching && query.data === undefined,
  error: query.error?.message ?? query.data?.error ?? null,
  loaded: query.data !== undefined || query.isSuccess || query.isError,
});

export function useTaskDocuments(task: ResolvedTaskCard, workspace: WorkspaceRef) {
  const queryClient = useQueryClient();
  const codes = useMemo(
    () => task.taskWorkflow.definition.artifacts.map(({ id }) => id),
    [task.taskWorkflow],
  );
  const options = useMemo(
    () => codes.map((code) => taskDocumentQueryOptions(queryClient, workspace, task.id, code)),
    [codes, queryClient, workspace, task.id],
  );
  const queries = useQueries({ queries: options });
  const reloadDocument = useCallback(
    (code: string): void => {
      const option = options[codes.indexOf(code)];
      if (!option)
        throw new Error(
          `Task "${task.id}" has no workflow artifact "${code}". Reload its workflow.`,
        );
      void queryClient.cancelQueries({ queryKey: option.queryKey, exact: true });
      void fetchFreshTaskDocumentFromQuery(queryClient, workspace, task.id, code).catch(
        () => undefined,
      );
    },
    [codes, options, task.id, queryClient, workspace],
  );
  return {
    documents: Object.fromEntries(
      codes.map((code, index) => [code, toTaskDocumentState(queries[index]!)]),
    ),
    reloadDocument,
  };
}
