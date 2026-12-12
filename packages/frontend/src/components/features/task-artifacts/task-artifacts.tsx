import { ShortcutScope, ShortcutButton } from "@/features/shortcuts/shortcut-controls";

import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import { TaskArtifactWorkflowScope, useArtifactWorkflow } from "./task-artifact-workflow-context";
import type {
  TaskArtifact,
  TaskArtifactCollection,
  TaskAssetRenderContext,
} from "@openducktor/contracts";
import { workflowArtifactId } from "@openducktor/contracts";
import {
  workflowArtifactLabel,
  workflowArtifactVerdict,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import {
  taskArtifactContentQueryOptions,
  taskArtifactsQueryOptions,
} from "@openducktor/frontend-core/queries/artifacts";
import { taskDocumentQueryOptions } from "@openducktor/frontend-core/queries/documents";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronRight,
  FileCode2,
  FileImage,
  FileText,
  Files,
  Lock,
  Plus,
} from "lucide-react";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useMemo,
  useRef,
  useState,
  memo,
} from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CollapsibleCard, CollapsibleCardEmpty } from "@/components/ui/collapsible-card";
import { useDialogPresence } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipProvider } from "@/components/ui/tooltip";
import { formatElapsedAgo, useMinuteClock } from "@openducktor/frontend-core/lib/relative-time";
import {
  artifactFormatLabel,
  formatFileSize,
  groupTaskArtifacts,
} from "@openducktor/frontend-core/tasks/artifacts/artifact-presentation";
import { humanDate } from "@openducktor/frontend-core/tasks/presentation/task-display";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { cn } from "@/lib/utils";
import { ArtifactActionDialog, type ArtifactAction } from "./artifact-action-dialog";
import { TaskArtifactPreview } from "./task-artifact-preview";
import { FreeArtifactControls, WorkflowArtifactControls } from "./artifact-controls";

export type TaskArtifactsProps = {
  taskId: string;
  workspaceId: string;
  task?: TaskCard | undefined;
  artifactSummary?: TaskCard["artifactSummary"];
};

export type ArtifactSelection =
  | { kind: "collection" }
  | { kind: "workflow"; code: string }
  | { kind: "artifact"; artifactId: string };

export type TaskArtifactsViewProps = TaskArtifactsProps & {
  selection: ArtifactSelection;
  onSelectionChange: (selection: ArtifactSelection) => void;
};

const scopeKey = (props: TaskArtifactsProps): string => `${props.workspaceId}:${props.taskId}`;

/** Artifacts as a panel that fills its parent. The caller owns the selection. */
export function TaskArtifactsView(props: TaskArtifactsViewProps): ReactElement {
  return (
    <TooltipProvider>
      <TaskArtifactWorkflowScope
        workspaceId={props.workspaceId}
        taskId={props.taskId}
        task={props.task}
      >
        <ArtifactPanel key={scopeKey(props)} {...props} />
      </TaskArtifactWorkflowScope>
    </TooltipProvider>
  );
}

/** Artifacts as a collapsible card that grows with its content, with its own selection. */
export function TaskArtifactsSection(props: TaskArtifactsProps): ReactElement {
  return (
    <TooltipProvider>
      <TaskArtifactWorkflowScope
        workspaceId={props.workspaceId}
        taskId={props.taskId}
        task={props.task}
      >
        <ArtifactSection key={scopeKey(props)} {...props} />
      </TaskArtifactWorkflowScope>
    </TooltipProvider>
  );
}

type ArtifactCollectionState = ReturnType<typeof useArtifactCollection>;

function useArtifactCollection({
  workspaceId,
  taskId,
  artifactSummary,
  selection,
  onSelectionChange,
}: TaskArtifactsViewProps) {
  const queryClient = useQueryClient();
  const collection = useQuery(taskArtifactsQueryOptions(queryClient, { workspaceId }, taskId));
  const [action, setAction] = useState<ArtifactAction | null>(null);
  const [actionOpen, setActionOpen] = useState(false);
  // The panel keeps its state with the kept view, so a switch closes the action dialog.
  useOnSessionViewHide(() => setActionOpen(false));
  const sectionRef = useRef<HTMLElement>(null);
  const actionTrigger = useRef<HTMLElement | null>(null);
  const actionPresence = useDialogPresence(actionOpen);
  const canManage = collection.data?.canManageFree === true && !collection.error;
  const {
    artifact: selected,
    artifactId: selectedId,
    isAbsentWorkflow,
  } = resolveSelection(collection.data?.artifacts, selection, taskId, artifactSummary);
  const openAction = useCallback((next: ArtifactAction, trigger: HTMLElement) => {
    actionTrigger.current = trigger;
    setAction(next);
    setActionOpen(true);
  }, []);
  const select = useCallback(
    (artifactId: string) => {
      onSelectionChange({ kind: "artifact", artifactId });
      requestAnimationFrame(() =>
        sectionRef.current?.querySelector<HTMLButtonElement>("button")?.focus(),
      );
    },
    [onSelectionChange],
  );
  const back = useCallback(() => {
    onSelectionChange({ kind: "collection" });
    requestAnimationFrame(() => {
      const rows = sectionRef.current?.querySelectorAll<HTMLButtonElement>("[data-artifact-id]");
      const row = Array.from(rows ?? []).find((item) => item.dataset.artifactId === selectedId);
      const target = row ?? sectionRef.current?.querySelector<HTMLButtonElement>("button");
      target?.focus();
    });
  }, [selectedId, onSelectionChange]);
  // A deleted artifact cannot show, so the panel shows the list again.
  const showCollectionAfterDelete = useCallback(
    (artifactId: string) => {
      if (selection.kind === "artifact" && selection.artifactId === artifactId)
        onSelectionChange({ kind: "collection" });
    },
    [selection, onSelectionChange],
  );
  const restoreActionFocus = useCallback((event: Event) => {
    event.preventDefault();
    const target = actionTrigger.current?.isConnected
      ? actionTrigger.current
      : sectionRef.current?.querySelector<HTMLButtonElement>("button");
    target?.focus();
  }, []);
  return {
    sectionRef,
    collection,
    canManage,
    selected,
    selectedId,
    isAbsentWorkflow,
    select,
    back,
    openAction,
    dialog:
      actionPresence && action ? (
        <ArtifactActionDialog
          workspaceId={workspaceId}
          key={action.kind === "create" ? "create" : `${action.kind}:${action.artifact.artifactId}`}
          action={action}
          taskId={taskId}
          canManage={canManage}
          open={actionOpen}
          onOpenChange={setActionOpen}
          onDeleted={showCollectionAfterDelete}
          onCloseAutoFocus={restoreActionFocus}
        />
      ) : null,
  };
}

/**
 * The open artifact, or the collection header with `children` as the body, then the notice.
 * The parent sets the height.
 */
function ArtifactBrowser({
  view,
  state,
  children,
}: {
  view: TaskArtifactsViewProps;
  state: ArtifactCollectionState;
  children: ReactNode;
}): ReactElement {
  const taskWorkflow = useArtifactWorkflow();
  const { selection } = view;
  return (
    <>
      {state.selectedId ? (
        <ArtifactContent
          key={state.selectedId}
          taskId={view.taskId}
          artifactId={state.selectedId}
          title={state.selected?.name ?? selectionTitle(selection, taskWorkflow)}
          workspaceId={view.workspaceId}
          artifact={state.selected}
          workflowCode={selection.kind === "workflow" ? selection.code : undefined}
          canManage={state.canManage}
          onBack={state.back}
          onAction={state.openAction}
        />
      ) : (
        <>
          <CollectionHeader
            selection={selection}
            canManage={state.canManage}
            onBack={state.back}
            onAction={state.openAction}
          />
          <div className="min-h-0 flex-1 overflow-auto p-3">{children}</div>
        </>
      )}
      <CollectionNotice
        collection={state.collection}
        className="border-t border-border px-3 py-2"
      />
    </>
  );
}

const PANEL_EMPTY = (
  <div className="flex flex-col items-center gap-3 px-5 py-12 text-center">
    <Files className="size-7 text-muted-foreground" aria-hidden="true" />
    <div className="flex flex-col gap-1">
      <p className="text-sm font-medium">No artifacts yet</p>
      <p className="max-w-64 text-xs leading-relaxed text-muted-foreground">
        Keep files and workflow outputs together for this task.
      </p>
    </div>
  </div>
);

const SECTION_EMPTY = (
  <CollapsibleCardEmpty className="mx-2">No artifacts yet.</CollapsibleCardEmpty>
);

const SECTION_ICON = <Files className="size-3.5" aria-hidden="true" />;

function ArtifactPanel(props: TaskArtifactsViewProps): ReactElement {
  const state = useArtifactCollection(props);
  return (
    <section
      ref={state.sectionRef}
      aria-label="Task artifacts"
      className="flex h-full min-h-0 flex-col"
    >
      <ArtifactBrowser view={props} state={state}>
        <CollectionBody
          collection={state.collection}
          selection={props.selection}
          isAbsentWorkflow={state.isAbsentWorkflow}
          density="default"
          empty={PANEL_EMPTY}
          onSelect={state.select}
        />
      </ArtifactBrowser>
      {state.dialog}
    </section>
  );
}

function ArtifactSection(props: TaskArtifactsProps): ReactElement {
  const [selection, onSelectionChange] = useState<ArtifactSelection>({ kind: "collection" });
  const view = { ...props, selection, onSelectionChange };
  const state = useArtifactCollection(view);
  const { collection } = state;
  const count = collection.data?.artifacts.length ?? 0;
  const body = (
    <CollectionBody
      collection={collection}
      selection={selection}
      isAbsentWorkflow={state.isAbsentWorkflow}
      density="compact"
      empty={SECTION_EMPTY}
      onSelect={state.select}
    />
  );
  return (
    <>
      <CollapsibleCard
        title="Artifacts"
        icon={SECTION_ICON}
        summary={count > 0 ? String(count) : null}
        // The task summary opens the card before the list loads. A failed read opens it too,
        // so its alert and Retry show.
        defaultExpanded={
          count > 0 || hasWorkflowArtifact(props.artifactSummary) || collection.errorUpdateCount > 0
        }
        headerAction={
          state.canManage ? <AddArtifactButton size="xs" onAction={state.openAction} /> : null
        }
      >
        <section ref={state.sectionRef} aria-label="Task artifacts" className="flex flex-col gap-2">
          {selection.kind === "collection" ? (
            <>
              <div className="-mx-2">{body}</div>
              <CollectionNotice collection={collection} />
            </>
          ) : (
            // An open item fills the card to its edges, so the card stays the only frame.
            <div
              className={cn(
                "-mx-3 -mb-3 flex flex-col border-t border-border",
                state.selectedId && "h-[min(65dvh,40rem)] min-h-64",
              )}
            >
              <ArtifactBrowser view={view} state={state}>
                {body}
              </ArtifactBrowser>
            </div>
          )}
        </section>
      </CollapsibleCard>
      {state.dialog}
    </>
  );
}

const hasWorkflowArtifact = (summary: TaskArtifactsProps["artifactSummary"]): boolean =>
  summary !== undefined && Object.values(summary).some((state) => state.present);

function AddArtifactButton({
  size,
  onAction,
}: {
  size: "xs" | "sm";
  onAction: (action: ArtifactAction, trigger: HTMLElement) => void;
}): ReactElement {
  const root = useRef<HTMLButtonElement>(null);
  const shortcutOwner = useLocalShortcuts(
    root,
    [
      {
        id: "artifact-add" as const,
        run: () => {
          if (root.current) onAction({ kind: "create" }, root.current);
        },
      },
    ],
    '[aria-label="Task artifacts"]',
  );
  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <ShortcutButton
        shortcutId="artifact-add"
        ref={root}
        variant="ghost"
        size={size}
        onClick={(event) => onAction({ kind: "create" }, event.currentTarget)}
      >
        <Plus aria-hidden="true" />
        Add artifact
      </ShortcutButton>
    </ShortcutScope>
  );
}

function CollectionHeader({
  selection,
  canManage,
  onBack,
  onAction,
}: {
  selection: ArtifactSelection;
  canManage: boolean;
  onBack: () => void;
  onAction: (action: ArtifactAction, trigger: HTMLElement) => void;
}): ReactElement {
  const taskWorkflow = useArtifactWorkflow();
  const hasSelection = selection.kind !== "collection";
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
      {hasSelection ? <BackButton onClick={onBack} /> : null}
      <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
        {selectionTitle(selection, taskWorkflow)}
      </h2>
      {canManage && !hasSelection ? <AddArtifactButton size="sm" onAction={onAction} /> : null}
    </div>
  );
}

function CollectionNotice({
  collection,
  className,
}: {
  collection: UseQueryResult<TaskArtifactCollection>;
  className?: string;
}): ReactElement | null {
  if (collection.error)
    return (
      <div
        role="alert"
        className={cn("flex shrink-0 items-center gap-2 text-xs text-destructive", className)}
      >
        <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          Cannot load artifacts. {collection.error.message}
        </p>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            void collection.refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  if (collection.data && !collection.data.canManageFree)
    return (
      <p
        className={cn("flex shrink-0 items-center gap-2 text-xs text-muted-foreground", className)}
      >
        <Lock className="size-3" aria-hidden="true" />
        This task is closed. Free artifacts are read-only.
      </p>
    );
  return null;
}

function CollectionBody({
  collection,
  selection,
  isAbsentWorkflow,
  density,
  empty,
  onSelect,
}: {
  collection: UseQueryResult<TaskArtifactCollection>;
  selection: ArtifactSelection;
  isAbsentWorkflow: boolean;
  density: ListDensity;
  empty: ReactElement;
  onSelect: (id: string) => void;
}): ReactElement | null {
  if (isAbsentWorkflow) return <UnavailableSelection selection={selection} />;
  if (collection.isPending) return <CollectionLoading />;
  if (selection.kind !== "collection")
    return collection.isSuccess ? <UnavailableSelection selection={selection} /> : null;
  if (!collection.data) return null;
  if (collection.data.artifacts.length === 0 && collection.isSuccess) return empty;
  return (
    <ArtifactList artifacts={collection.data.artifacts} density={density} onSelect={onSelect} />
  );
}

function UnavailableSelection({ selection }: { selection: ArtifactSelection }): ReactElement {
  const taskWorkflow = useArtifactWorkflow();
  return (
    <p role="status" className="py-3 text-sm text-muted-foreground">
      {selection.kind === "workflow"
        ? `${workflowArtifactLabel(selection.code, taskWorkflow)} has not been created yet.`
        : "This artifact is no longer available. Return to All artifacts to select another item."}
    </p>
  );
}

const listDensityClasses = {
  default: { list: "gap-5", heading: "pb-1", row: "py-2.5", text: "gap-1" },
  compact: { list: "gap-2", heading: "", row: "py-1.5", text: "gap-0.5" },
};
type ListDensity = keyof typeof listDensityClasses;

function ArtifactList({
  artifacts,
  density,
  onSelect,
}: {
  artifacts: TaskArtifact[];
  density: ListDensity;
  onSelect: (id: string) => void;
}): ReactElement {
  const taskWorkflow = useArtifactWorkflow();
  const classes = listDensityClasses[density];
  const { workflow, files } = groupTaskArtifacts(artifacts, taskWorkflow);
  const groups: { name: string; items: TaskArtifact[] }[] = [
    { name: "Workflow", items: workflow },
    { name: "Files", items: files },
  ];
  return (
    <div className={cn("flex flex-col", classes.list)}>
      {groups.map(({ name, items }) => {
        if (items.length === 0) return null;
        return (
          <div key={name} className="flex flex-col gap-1">
            <h3 className={cn("px-2 text-xs font-medium text-muted-foreground", classes.heading)}>
              {name}
            </h3>
            <ul className="flex flex-col gap-0.5">
              {items.map((artifact) => (
                <li key={artifact.artifactId}>
                  <Button
                    variant="ghost"
                    data-artifact-id={artifact.artifactId}
                    className={cn(
                      "h-auto w-full min-w-0 justify-start gap-3 px-2 text-left",
                      classes.row,
                    )}
                    onClick={() => onSelect(artifact.artifactId)}
                  >
                    <ArtifactIcon artifact={artifact} />
                    <span className={cn("flex min-w-0 flex-1 flex-col", classes.text)}>
                      <span className="truncate text-sm font-medium">{artifact.name}</span>
                      <ArtifactMetadata artifact={artifact} />
                    </span>
                    <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

type ArtifactContentProps = Omit<TaskArtifactsProps, "artifactSummary"> & {
  artifactId: string;
  title: string;
  artifact: TaskArtifact | undefined;
  workflowCode: string | undefined;
  canManage: boolean;
  onBack: () => void;
  onAction: (action: ArtifactAction, trigger: HTMLElement) => void;
};

const ArtifactContent = memo(function ArtifactContent(props: ArtifactContentProps): ReactElement {
  const code =
    props.artifact?.classification === "workflow" ? props.artifact.code : props.workflowCode;
  if (code) return <WorkflowArtifactContent {...props} workflowCode={code} />;
  return <FreeArtifactContent {...props} />;
});

function FreeArtifactContent({
  workspaceId,
  taskId,
  artifactId,
  title,
  artifact,
  canManage,
  onBack,
  onAction,
}: ArtifactContentProps): ReactElement {
  const queryClient = useQueryClient();
  const content = useQuery(
    taskArtifactContentQueryOptions(queryClient, { workspaceId }, taskId, artifactId),
  );
  const data = content.error ? undefined : content.data;
  const metadata = artifact ?? data?.artifact;
  const name = metadata?.name ?? title;
  const isCurrent = Boolean(data && (!artifact || data.artifact.revision === artifact.revision));
  return (
    <ArtifactContentView
      name={name}
      onBack={onBack}
      error={content.error?.message ?? null}
      onRetry={() => void content.refetch()}
      isCurrent={isCurrent}
      controls={
        metadata?.classification === "free" ? (
          <FreeArtifactControls
            artifact={metadata}
            content={data}
            canManage={canManage}
            onAction={onAction}
          />
        ) : null
      }
      footer={
        <ArtifactContentFooter artifact={metadata} isUpdating={Boolean(data && !isCurrent)} />
      }
    >
      {data ? <TaskArtifactPreview artifact={data.artifact} bytes={data.bytes} /> : null}
    </ArtifactContentView>
  );
}

function WorkflowArtifactContent({
  taskId,
  workspaceId,
  title,
  artifact,
  workflowCode,
  onBack,
}: ArtifactContentProps & { workflowCode: string }): ReactElement {
  const taskWorkflow = useArtifactWorkflow();
  const queryClient = useQueryClient();
  const content = useQuery(
    taskDocumentQueryOptions(queryClient, { workspaceId }, taskId, workflowCode),
  );
  const error = content.error?.message ?? content.data?.error ?? null;
  const data = error ? undefined : content.data;
  const isAbsent = data?.markdown === "" && data.updatedAt === null;
  const name = artifact?.name ?? title;
  const isCurrent = Boolean(data && !content.isFetching);
  const taskAssetContext = useMemo<Omit<TaskAssetRenderContext, "assetId"> | undefined>(
    () => (workspaceId ? { workspaceId, taskId, scope: "description" } : undefined),
    [workspaceId, taskId],
  );
  const previewArtifact = useMemo(
    () => ({
      taskId,
      artifactId: workflowArtifactId(taskId, workflowCode),
      code: workflowCode,
      name,
      mediaType: "text/markdown",
    }),
    [taskId, workflowCode, name],
  );
  let preview: ReactElement | null = null;
  if (data) {
    if (isAbsent) {
      preview = (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          {workflowArtifactLabel(workflowCode, taskWorkflow)} has not been created yet.
        </p>
      );
    } else {
      preview = (
        <TaskArtifactPreview
          artifact={previewArtifact}
          markdown={data.markdown}
          {...(taskAssetContext ? { markdownAssetContext: taskAssetContext } : {})}
        />
      );
    }
  }
  return (
    <ArtifactContentView
      name={name}
      onBack={onBack}
      error={error}
      onRetry={() => void content.refetch()}
      isCurrent={isCurrent}
      controls={
        <WorkflowArtifactControls
          taskId={taskId}
          workflowCode={workflowCode}
          name={name}
          markdown={isAbsent ? undefined : data?.markdown}
          taskAssetContext={taskAssetContext}
        />
      }
      footer={
        <ArtifactContentFooter artifact={artifact} isUpdating={Boolean(data && !isCurrent)} />
      }
    >
      {preview}
    </ArtifactContentView>
  );
}

function ArtifactContentView({
  name,
  onBack,
  controls,
  footer,
  error,
  onRetry,
  isCurrent,
  children,
}: {
  name: string;
  onBack: () => void;
  controls: ReactNode;
  footer: ReactNode;
  error: string | null;
  onRetry: () => void;
  isCurrent: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div data-artifact-view className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <BackButton onClick={onBack} />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{name}</h2>
        <div className="flex shrink-0 items-center gap-1">{controls}</div>
      </div>
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        aria-busy={!error && !isCurrent}
      >
        {error ? (
          <div
            role="alert"
            className="flex min-h-0 flex-1 flex-col items-start gap-3 overflow-auto p-4 text-sm"
          >
            <p className="text-destructive [overflow-wrap:anywhere]">
              Cannot read "{name}". {error}
            </p>
            <Button variant="outline" size="sm" onClick={onRetry}>
              Retry read
            </Button>
          </div>
        ) : null}
        {!children && !error ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            Loading artifact…
          </p>
        ) : null}
        {children}
      </div>
      {footer}
    </div>
  );
}

function ArtifactContentFooter({
  artifact,
  isUpdating,
}: {
  artifact: TaskArtifact | undefined;
  isUpdating: boolean;
}): ReactElement {
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-3 py-2">
      {artifact?.classification === "free" ? (
        <span
          className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
          title={artifact.fileName}
        >
          {artifact.fileName}
        </span>
      ) : null}
      {isUpdating ? (
        <span role="status" className="shrink-0 text-xs text-muted-foreground">
          Updating preview…
        </span>
      ) : null}
      {artifact && !isUpdating ? <ArtifactMetadata artifact={artifact} /> : null}
    </div>
  );
}

function resolveSelection(
  artifacts: TaskArtifact[] | undefined,
  selection: ArtifactSelection,
  taskId: string,
  summary: TaskArtifactsProps["artifactSummary"],
) {
  const artifact = findArtifact(artifacts, selection);
  if (selection.kind === "workflow" && summary) {
    const exists = summary[selection.code]?.present === true;
    return {
      artifact,
      artifactId: exists ? workflowArtifactId(taskId, selection.code) : undefined,
      isAbsentWorkflow: !exists,
    };
  }
  return { artifact, artifactId: artifact?.artifactId, isAbsentWorkflow: false };
}

function findArtifact(
  artifacts: TaskArtifact[] | undefined,
  selection: ArtifactSelection,
): TaskArtifact | undefined {
  switch (selection.kind) {
    case "collection":
      return undefined;
    case "artifact":
      return artifacts?.find((item) => item.artifactId === selection.artifactId);
    case "workflow":
      return artifacts?.find(
        (item) => item.classification === "workflow" && item.code === selection.code,
      );
  }
}

function selectionTitle(
  selection: ArtifactSelection,
  taskWorkflow: import("@openducktor/workflows").TaskWorkflow,
): string {
  switch (selection.kind) {
    case "collection":
      return "Artifacts";
    case "artifact":
      return "Artifact unavailable";
    case "workflow":
      return workflowArtifactLabel(selection.code, taskWorkflow);
  }
}

function BackButton({ onClick }: { onClick: () => void }): ReactElement {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-7 shrink-0"
      aria-label="All artifacts"
      onClick={onClick}
    >
      <ArrowLeft aria-hidden="true" />
    </Button>
  );
}

function ArtifactMetadata({ artifact }: { artifact: TaskArtifact }): ReactElement {
  const now = useMinuteClock();
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal text-muted-foreground">
      <span title={artifact.mediaType}>{artifactFormatLabel(artifact.mediaType)}</span>
      {artifact.classification === "free" ? <span>{formatFileSize(artifact.byteSize)}</span> : null}
      {artifact.updatedAt ? (
        <time dateTime={artifact.updatedAt} title={humanDate(artifact.updatedAt)}>
          {formatElapsedAgo(now - Date.parse(artifact.updatedAt))}
        </time>
      ) : null}
      {artifact.classification === "workflow" && artifact.verdict ? (
        <VerdictBadge code={artifact.code} verdict={artifact.verdict} />
      ) : null}
    </span>
  );
}

function VerdictBadge({ code, verdict }: { code: string; verdict: string }): ReactElement {
  const taskWorkflow = useArtifactWorkflow();
  const declared = workflowArtifactVerdict(code, verdict, taskWorkflow);
  return (
    <Badge variant={declared?.passes ? "success" : "danger"}>{declared?.label ?? verdict}</Badge>
  );
}

function ArtifactIcon({ artifact }: { artifact: TaskArtifact }): ReactElement {
  const mediaType = artifact.mediaType.toLowerCase();
  if (mediaType.startsWith("image/"))
    return <FileImage className="size-4 text-muted-foreground" aria-hidden="true" />;
  if (["text/html", "application/json"].includes(mediaType))
    return <FileCode2 className="size-4 text-muted-foreground" aria-hidden="true" />;
  return <FileText className="size-4 text-muted-foreground" aria-hidden="true" />;
}

function CollectionLoading(): ReactElement {
  return (
    <div role="status" aria-label="Loading artifacts" className="flex flex-col gap-3 p-2">
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex items-center gap-3">
          <Skeleton className="size-8" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="h-2.5 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}
