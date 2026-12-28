import { sharedRepoFilesQueryKeys } from "./shared-repo-files";
import type {
  HostEventPayload,
  WorkflowDraftSaveResult,
  WorkflowDraftWrite,
} from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import { type ClientConnection, connectionOf } from "../connection/client-connection";
import { useClientConnection } from "../connection/client-connection-react";
import { errorMessage } from "../lib/errors";
import { CONNECTION_RECONNECTED_EVENT_KIND } from "../recovery/connection-control-events";
import { autopilotQueryKeys } from "./autopilot";
import { workflowLibraryQueryKeys } from "./workflow-library";
import { taskQueryKeys } from "./tasks";
import { workflowQueryKeys } from "./workflows";
import { workspaceQueryKeys } from "./workspace";

/**
 * A change of the host workflow library: `draft` changed one draft only, `commit` changed
 * anything else, and `missed` is a reconnect after which events can be missing.
 */
export type WorkflowLibraryChange =
  | { readonly kind: "draft"; readonly write: WorkflowDraftWrite }
  | { readonly kind: "commit" | "missed" };

const changeOf = (
  payload: HostEventPayload<"openducktor://workflow-library-changed">,
): WorkflowLibraryChange =>
  payload.scope === "draft"
    ? {
        kind: "draft",
        write: { workflowId: payload.workflowId, draftUpdatedAtMs: payload.draftUpdatedAtMs },
      }
    : { kind: "commit" };

/**
 * The draft saves of this client for each query client: the running save of each workflow ID, and
 * the saved writes whose echo did not come yet.
 */
type OwnDraftWrites = {
  readonly running: Map<string, Promise<void>>;
  readonly saved: Set<string>;
};

const ownDraftWritesByClient = new WeakMap<QueryClient, OwnDraftWrites>();

const ownDraftWritesOf = (queryClient: QueryClient): OwnDraftWrites => {
  let own = ownDraftWritesByClient.get(queryClient);
  if (own === undefined) {
    own = { running: new Map(), saved: new Set() };
    ownDraftWritesByClient.set(queryClient, own);
  }
  return own;
};

const draftWriteKey = ({ workflowId, draftUpdatedAtMs }: WorkflowDraftWrite): string =>
  JSON.stringify([workflowId, draftUpdatedAtMs]);

/**
 * Records a draft save of this client, so the library observer does not read the library again
 * for its echo. The view that saved already has the saved draft. A save that renames the workflow
 * is not recorded, because the library list then has a new workflow ID. A save that creates the
 * draft marks the library list stale once, because the list shows which workflows have a draft.
 */
export const recordOwnWorkflowDraftSave = <Result extends WorkflowDraftSaveResult>(
  queryClient: QueryClient,
  workflowId: string,
  save: Promise<Result>,
  { createsDraft }: { readonly createsDraft: boolean },
): Promise<Result> => {
  const own = ownDraftWritesOf(queryClient);
  const settled = save.then(
    (result) => {
      if (result.workflowId === workflowId && result.draftUpdatedAtMs !== undefined)
        own.saved.add(draftWriteKey({ workflowId, draftUpdatedAtMs: result.draftUpdatedAtMs }));
      if (createsDraft)
        void queryClient.invalidateQueries({
          queryKey: workflowLibraryQueryKeys.list,
          exact: true,
        });
    },
    () => {},
  );
  own.running.set(workflowId, settled);
  void settled.then(() => {
    if (own.running.get(workflowId) === settled) own.running.delete(workflowId);
  });
  return save;
};

/** Whether a draft write is the echo of a save of this client. The echo can come before the result. */
const isOwnDraftWrite = async (
  queryClient: QueryClient,
  write: WorkflowDraftWrite,
): Promise<boolean> => {
  const own = ownDraftWritesOf(queryClient);
  await own.running.get(write.workflowId);
  return own.saved.delete(draftWriteKey(write));
};

/**
 * The reads that a draft write of another view can change: the library list, and the draft
 * document and draft task moves of its workflow.
 */
const refreshDraftReads = async (
  queryClient: QueryClient,
  write: WorkflowDraftWrite,
): Promise<void> => {
  if (await isOwnDraftWrite(queryClient, write)) return;
  await Promise.all(
    [
      workflowLibraryQueryKeys.list,
      workflowLibraryQueryKeys.document(write.workflowId, null),
      workflowLibraryQueryKeys.taskMoves(write.workflowId, "draft"),
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey, exact: true })),
  );
};

/**
 * The reads that a library commit can change, apart from the workflow catalog and the workspace
 * reads: the library reads and the settings that are keyed by a workflow or a role.
 */
const refreshLibraryAndSettingsReads = async (queryClient: QueryClient): Promise<void> => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: workflowLibraryQueryKeys.all }),
    // A checkout trust decision or a repository workflow edit also commits a library change.
    queryClient.invalidateQueries({ queryKey: sharedRepoFilesQueryKeys.all }),
    queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.settingsSnapshot() }),
    queryClient.invalidateQueries({ queryKey: [...workspaceQueryKeys.all, "repo-config"] }),
    queryClient.invalidateQueries({ queryKey: autopilotQueryKeys.settings(), exact: true }),
  ]);
};

/**
 * Applies a library commit: a publication, a task move, an availability, or a role change. It marks
 * the catalog, every workspace read, the task lists, the library reads, and the settings reads
 * stale. Task cards hold their compiled workflow, so a role change reaches them only when the
 * lists resolve again against the new catalog. Only the reads that a view observes read again.
 */
export const applyWorkflowLibraryChange = async (queryClient: QueryClient): Promise<void> => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: workflowQueryKeys.all }),
    queryClient.invalidateQueries({ queryKey: taskQueryKeys.all }),
    refreshLibraryAndSettingsReads(queryClient),
  ]);
};

/**
 * Calls `onChange` for each library change from the host event stream. A failed subscription
 * shows a warning, because workflow views then stop updating live. Returns the unsubscribe.
 */
const listenToWorkflowLibraryChanges = (
  connection: ClientConnection,
  onChange: (change: WorkflowLibraryChange) => void | Promise<void>,
): (() => void) => {
  let closed = false;
  let stop: (() => void) | null = null;
  void connection.host
    .subscribeWorkflowLibraryChanges(async (event) => {
      if (closed) return;
      if ("__openducktorConnectionControl" in event) {
        if (event.kind === CONNECTION_RECONNECTED_EVENT_KIND && event.missedEvents)
          await onChange({ kind: "missed" });
        return;
      }
      await onChange(changeOf(event));
    })
    .then((unsubscribe) => {
      if (closed) unsubscribe();
      else stop = unsubscribe;
    })
    .catch((cause: unknown) => {
      if (closed) return;
      connection.feedback.show("warning", "Workflows may be out of date", {
        id: WORKFLOW_LIBRARY_FEEDBACK_ID,
        description: `${errorMessage(cause)} Reload OpenDucktor to try again.`,
        duration: Number.POSITIVE_INFINITY,
      });
    });
  return () => {
    closed = true;
    stop?.();
  };
};

/**
 * Keeps the workflow reads of a query client current from the host event stream. A draft change
 * marks only the draft reads stale, since a draft reaches no task, board, or setting. The echo of a
 * draft save of this client marks nothing stale. After a reconnect with missed events, the task
 * recovery reloads the catalog and the boards, and this observer reads the library and settings
 * again. Returns the unsubscribe.
 */
export const observeWorkflowLibraryChanges = (queryClient: QueryClient): (() => void) =>
  listenToWorkflowLibraryChanges(connectionOf(queryClient), async (change) => {
    if (change.kind === "draft") await refreshDraftReads(queryClient, change.write);
    else if (change.kind === "missed") {
      // The echo of a recorded save can be one of the missed events.
      ownDraftWritesOf(queryClient).saved.clear();
      await refreshLibraryAndSettingsReads(queryClient);
    } else await applyWorkflowLibraryChange(queryClient);
  });

/**
 * Calls `onChange` for each library change while the component stays mounted, such as an open
 * workflow editor that reloads its draft. `onChange` can change on each render.
 */
export const useWorkflowLibraryChanges = (
  onChange: (change: WorkflowLibraryChange) => void | Promise<void>,
): void => {
  const connection = useClientConnection();
  const handle = useEffectEvent(onChange);
  useEffect(
    () => listenToWorkflowLibraryChanges(connection, (change) => handle(change)),
    [connection],
  );
};

const WORKFLOW_LIBRARY_FEEDBACK_ID = "workflow-library-changes";
