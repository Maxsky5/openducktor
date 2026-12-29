import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { TASK_DOCUMENT_STALE_TIME_MS, documentQueryKeys } from "../../queries/documents";
import { taskEditorDraftKey, type RetainedTaskDocument } from "./task-editor-drafts";
import { type WorkflowDocumentCode } from "@openducktor/workflows";
import { useCallback, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { errorMessage } from "../../lib/errors";
import { withTimeout } from "../../lib/with-timeout";
import type { TaskDocumentPayload } from "../../types/task-documents";
import type { DocumentEditorView } from "./task-composer-types";

/** The workflow documents that the composer edits. */
export type TaskDocumentSection = WorkflowDocumentCode;

type DocumentSectionState = {
  serverMarkdown: string;
  draftMarkdown: string;
  updatedAt: string | null;
  isLoading: boolean;
  loaded: boolean;
  error: string | null;
};

type TaskDocumentEditorState = Record<TaskDocumentSection, DocumentSectionState>;
type TaskDocumentViewState = Record<TaskDocumentSection, DocumentEditorView>;

type UseTaskDocumentEditorStateArgs = {
  open: boolean;
  taskId: string | null;
  activeSection: TaskDocumentSection | null;
  documentCodes: readonly string[];
  loadDocument: (taskId: string, code: TaskDocumentSection) => Promise<TaskDocumentPayload>;
  loadTimeoutMs?: number;
  workspaceId?: string | null;
  retainedDrafts?: Map<string, RetainedTaskDocument>;
};

type UseTaskDocumentEditorStateResult = {
  documents: TaskDocumentEditorState;
  views: TaskDocumentViewState;
  loadSection: (section: TaskDocumentSection, force?: boolean) => Promise<void>;
  setView: (section: TaskDocumentSection, view: DocumentEditorView) => void;
  updateDraft: (section: TaskDocumentSection, markdown: string) => void;
  discardDraft: (section: TaskDocumentSection) => void;
  applySaved: (section: TaskDocumentSection, markdown: string, updatedAt: string) => void;
};

const DOCUMENT_LOAD_TIMEOUT_MS = 15000;

type TaskDocumentEditorContext = {
  open: boolean;
  taskId: string | null;
  documentCodes: readonly string[];
  workspaceId: string | null;
  queryClient: QueryClient;
  retainedDrafts: Map<string, RetainedTaskDocument> | undefined;
};

type TaskDocumentEditorLocalState = {
  context: TaskDocumentEditorContext;
  documents: TaskDocumentEditorState;
  views: TaskDocumentViewState;
};

type TaskDocumentEditorAction = {
  context: TaskDocumentEditorContext;
  section: TaskDocumentSection;
} & (
  | { type: "sectionLoadStarted" | "draftDiscarded" }
  | { type: "sectionLoadSucceeded"; payload: TaskDocumentPayload }
  | { type: "sectionLoadFailed"; error: string }
  | { type: "viewSet"; view: DocumentEditorView }
  | { type: "draftUpdated"; markdown: string }
  | { type: "savedApplied"; markdown: string; updatedAt: string }
);

const createInitialDocumentState = (context: TaskDocumentEditorContext): TaskDocumentEditorState =>
  Object.fromEntries(
    context.documentCodes.map((code) => {
      const cached = freshDocument(context, code);
      return [
        code,
        {
          serverMarkdown: cached?.markdown ?? "",
          draftMarkdown: cached?.markdown ?? "",
          updatedAt: cached?.updatedAt ?? null,
          isLoading: false,
          // Check freshness again when this section first opens.
          loaded: false,
          error: cached?.error ?? null,
        },
      ];
    }),
  );

const createInitialViewState = (context: TaskDocumentEditorContext): TaskDocumentViewState =>
  Object.fromEntries(context.documentCodes.map((code) => [code, "split"]));
const createDocumentSectionState = (): DocumentSectionState => ({
  serverMarkdown: "",
  draftMarkdown: "",
  updatedAt: null,
  isLoading: false,
  loaded: false,
  error: null,
});

const createTaskDocumentEditorLocalState = (
  context: TaskDocumentEditorContext,
): TaskDocumentEditorLocalState => {
  const initial = createInitialDocumentState(context);
  return {
    context,
    documents: Object.fromEntries(
      Object.entries(initial).map(([code, document]) => {
        if (context.workspaceId === null || context.taskId === null) return [code, document];
        const retained = context.retainedDrafts?.get(
          taskEditorDraftKey(context.workspaceId, context.taskId, code),
        );
        return [code, retained ? { ...document, ...retained } : document];
      }),
    ),
    views: createInitialViewState(context),
  };
};

const getTaskDocumentEditorStateForContext = (
  state: TaskDocumentEditorLocalState,
  context: TaskDocumentEditorContext,
): TaskDocumentEditorLocalState =>
  state.context === context ? state : createTaskDocumentEditorLocalState(context);

const updateDocumentSection = (
  documents: TaskDocumentEditorState,
  section: TaskDocumentSection,
  update: (current: DocumentSectionState) => DocumentSectionState,
) =>
  ({
    ...documents,
    [section]: update(documents[section] ?? createDocumentSectionState()),
  }) satisfies TaskDocumentEditorState;

const taskDocumentEditorReducer = (
  state: TaskDocumentEditorLocalState,
  action: TaskDocumentEditorAction,
): TaskDocumentEditorLocalState => {
  const currentState = getTaskDocumentEditorStateForContext(state, action.context);

  switch (action.type) {
    case "sectionLoadStarted":
      return {
        ...currentState,
        documents: updateDocumentSection(currentState.documents, action.section, (section) => ({
          ...section,
          isLoading: true,
          error: null,
        })),
      };
    case "sectionLoadSucceeded":
      return {
        ...currentState,
        documents: updateDocumentSection(currentState.documents, action.section, (section) => ({
          // Keep the draft's base version so the save check can detect host changes.
          ...(section.draftMarkdown !== section.serverMarkdown
            ? section
            : {
                serverMarkdown: action.payload.markdown,
                draftMarkdown: action.payload.markdown,
                updatedAt: action.payload.updatedAt,
              }),
          isLoading: false,
          loaded: true,
          error: action.payload.error ?? null,
        })),
      };
    case "sectionLoadFailed":
      return {
        ...currentState,
        documents: updateDocumentSection(currentState.documents, action.section, (section) => ({
          ...section,
          isLoading: false,
          error: action.error,
        })),
      };
    case "viewSet":
      return {
        ...currentState,
        views: {
          ...currentState.views,
          [action.section]: action.view,
        },
      };
    case "draftUpdated":
      return {
        ...currentState,
        documents: updateDocumentSection(currentState.documents, action.section, (section) => ({
          ...section,
          draftMarkdown: action.markdown,
        })),
      };
    case "draftDiscarded":
      return {
        ...currentState,
        documents: updateDocumentSection(currentState.documents, action.section, (section) => ({
          ...section,
          draftMarkdown: section.serverMarkdown,
        })),
      };
    case "savedApplied":
      return {
        ...currentState,
        documents: updateDocumentSection(currentState.documents, action.section, (section) => ({
          ...section,
          serverMarkdown: action.markdown,
          draftMarkdown: action.markdown,
          updatedAt: action.updatedAt,
          loaded: true,
          isLoading: false,
          error: null,
        })),
      };
  }
};

export function useTaskDocumentEditorState({
  open,
  taskId,
  activeSection,
  documentCodes,
  loadDocument,
  loadTimeoutMs = DOCUMENT_LOAD_TIMEOUT_MS,
  workspaceId = null,
  retainedDrafts,
}: UseTaskDocumentEditorStateArgs): UseTaskDocumentEditorStateResult {
  const queryClient = useQueryClient();
  const editorContext = useMemo<TaskDocumentEditorContext>(
    () => ({ open, taskId, workspaceId, documentCodes, queryClient, retainedDrafts }),
    [open, taskId, workspaceId, documentCodes, queryClient, retainedDrafts],
  );
  const [localState, dispatchLocalState] = useReducer(
    taskDocumentEditorReducer,
    editorContext,
    createTaskDocumentEditorLocalState,
  );
  const currentState = getTaskDocumentEditorStateForContext(localState, editorContext);
  const contextRef = useRef<TaskDocumentEditorContext | null>(editorContext);
  const documentsRef = useRef<TaskDocumentEditorState>(currentState.documents);
  // A load of an old context does not block a load of the current one.
  const inFlightSectionsRef = useRef(
    new WeakMap<TaskDocumentEditorContext, Set<TaskDocumentSection>>(),
  );

  // Update the context and documents before a section load starts.
  useLayoutEffect(() => {
    contextRef.current = editorContext;
    return () => {
      if (contextRef.current === editorContext) contextRef.current = null;
    };
  }, [editorContext]);

  useLayoutEffect(() => {
    documentsRef.current = currentState.documents;
    // An edit that joins a load or a save result in one render gets the base version of that result.
    if (editorContext.open && editorContext.workspaceId !== null && editorContext.taskId !== null) {
      for (const [code, document] of Object.entries(currentState.documents)) {
        const key = taskEditorDraftKey(editorContext.workspaceId, editorContext.taskId, code);
        if (document.draftMarkdown === document.serverMarkdown)
          editorContext.retainedDrafts?.delete(key);
        else
          editorContext.retainedDrafts?.set(key, {
            draftMarkdown: document.draftMarkdown,
            serverMarkdown: document.serverMarkdown,
            updatedAt: document.updatedAt,
          });
      }
    }
  }, [currentState.documents, editorContext]);

  const loadSection = useCallback(
    (section: TaskDocumentSection, force = false): Promise<void> => {
      const loadContext = editorContext;
      if (!loadContext.open || !loadContext.taskId || loadContext !== contextRef.current) {
        return Promise.resolve();
      }

      const inFlightSections = inFlightSectionsRef.current.get(loadContext) ?? new Set();
      inFlightSectionsRef.current.set(loadContext, inFlightSections);
      const current = documentsRef.current[section] ?? createDocumentSectionState();
      if (inFlightSections.has(section) || (!force && current?.loaded)) {
        return Promise.resolve();
      }

      const cached = force ? undefined : freshDocument(loadContext, section);
      if (cached) {
        dispatchLocalState({
          type: "sectionLoadSucceeded",
          context: loadContext,
          payload: cached,
          section,
        });
        return Promise.resolve();
      }

      inFlightSections.add(section);
      dispatchLocalState({
        type: "sectionLoadStarted",
        context: loadContext,
        section,
      });

      return withTimeout(
        loadDocument(loadContext.taskId, section),
        loadTimeoutMs,
        "Timed out while loading the artifact.",
      )
        .then((payload) => {
          if (loadContext !== contextRef.current) {
            return;
          }
          inFlightSections.delete(section);
          dispatchLocalState({
            type: "sectionLoadSucceeded",
            context: loadContext,
            payload,
            section,
          });
        })
        .catch((reason) => {
          if (loadContext !== contextRef.current) {
            return;
          }
          inFlightSections.delete(section);
          dispatchLocalState({
            type: "sectionLoadFailed",
            context: loadContext,
            error: errorMessage(reason),
            section,
          });
        });
    },
    [editorContext, loadDocument, loadTimeoutMs],
  );

  useLayoutEffect(() => {
    if (!activeSection) {
      return;
    }
    void loadSection(activeSection);
  }, [activeSection, loadSection]);

  const setView = useCallback(
    (section: TaskDocumentSection, view: DocumentEditorView): void => {
      dispatchLocalState({
        type: "viewSet",
        context: editorContext,
        section,
        view,
      });
    },
    [editorContext],
  );

  const updateDraft = useCallback(
    (section: TaskDocumentSection, markdown: string): void => {
      if (editorContext.workspaceId !== null && editorContext.taskId !== null) {
        const current = documentsRef.current[section] ?? createDocumentSectionState();
        const key = taskEditorDraftKey(editorContext.workspaceId, editorContext.taskId, section);
        if (markdown === current.serverMarkdown) editorContext.retainedDrafts?.delete(key);
        else
          editorContext.retainedDrafts?.set(key, {
            draftMarkdown: markdown,
            serverMarkdown: current.serverMarkdown,
            updatedAt: current.updatedAt,
          });
      }
      dispatchLocalState({
        type: "draftUpdated",
        context: editorContext,
        markdown,
        section,
      });
    },
    [editorContext],
  );

  const discardDraft = useCallback(
    (section: TaskDocumentSection): void => {
      if (editorContext.workspaceId !== null && editorContext.taskId !== null)
        editorContext.retainedDrafts?.delete(
          taskEditorDraftKey(editorContext.workspaceId, editorContext.taskId, section),
        );
      dispatchLocalState({
        type: "draftDiscarded",
        context: editorContext,
        section,
      });
    },
    [editorContext],
  );

  const applySaved = useCallback(
    (section: TaskDocumentSection, markdown: string, updatedAt: string): void => {
      if (editorContext !== contextRef.current) return;
      if (editorContext.workspaceId !== null && editorContext.taskId !== null)
        editorContext.retainedDrafts?.delete(
          taskEditorDraftKey(editorContext.workspaceId, editorContext.taskId, section),
        );
      dispatchLocalState({
        type: "savedApplied",
        context: editorContext,
        markdown,
        section,
        updatedAt,
      });
    },
    [editorContext],
  );

  return {
    documents: currentState.documents,
    views: currentState.views,
    loadSection,
    setView,
    updateDraft,
    discardDraft,
    applySaved,
  };
}

/** Read only data that fetchQuery would treat as fresh. */
function freshDocument(
  context: TaskDocumentEditorContext,
  code: TaskDocumentSection,
): TaskDocumentPayload | undefined {
  const { open, workspaceId, taskId } = context;
  if (!open || !workspaceId || !taskId) return undefined;
  const query = context.queryClient.getQueryCache().find({
    queryKey: documentQueryKeys.document({ workspaceId }, taskId, code),
    exact: true,
  });
  return query && !query.isStaleByTime(TASK_DOCUMENT_STALE_TIME_MS)
    ? context.queryClient.getQueryData<TaskDocumentPayload>(query.queryKey)
    : undefined;
}
