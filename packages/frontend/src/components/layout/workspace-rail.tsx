import { SHORTCUT_POSITIONS } from "@openducktor/contracts";
import { ShortcutButton, ShortcutMenuItem } from "@/features/shortcuts/shortcut-controls";
import { useCommandPalettePageCommands } from "@/features/command-palette/command-palette-context";
import { PositionHint } from "@/features/shortcuts/position-hint";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  MeasuringStrategy,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { IncompleteWorkspaceRemoval, WorkspaceRecord } from "@openducktor/contracts";
import { EyeOff, Link2, Plus, Trash2, TriangleAlert } from "lucide-react";
import {
  type CSSProperties,
  type ReactElement,
  type MouseEvent as ReactMouseEvent,
  type RefCallback,
  startTransition,
  useId,
  useOptimistic,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router";
import { buildSessionsPageHref } from "@/features/session-navigation/sessions-route";
import { KANBAN_PATH } from "@/pages/kanban/kanban-task-link";
import { Button } from "@/components/ui/button";
import { useSettingsModal } from "@/components/features/settings/settings-modal";
import { useRunners, useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import {
  hasRepository,
  hasTaskBoard,
  isEditableWorkspace,
} from "@openducktor/frontend-core/workspaces/workspace-functions";
import { linkableRunners } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { RunnerStatus } from "@/components/features/runners/runner-picker";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  ContextMenuLabel,
  ContextMenuCheckboxItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { useDialogPresence } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useWorkspaceState } from "@/state/app-state-provider";
import { useWorkspaceActivity } from "@openducktor/frontend-core/workspace-activity/workspace-activity-context";
import { LinkWorkspaceDialog } from "../features/repository/link-workspace-dialog-loader";
import {
  WorkspaceCloseDialog,
  WorkspaceRemovalRecoveryDialog,
  WorkspaceRemoveDialog,
} from "../features/repository/workspace-lifecycle-dialogs";
import { WorkspaceRailActivityBadges } from "./workspace-rail-activity-badges";
import { useWorkspaceRailOrder } from "./workspace-rail-order";
import { WorkspaceTile } from "./workspace-tile";
import { HostSwitcher } from "./host-connection";
import { ProcessesRailButton } from "@/components/features/processes/processes-surfaces";
import { useWorkspacePreviewTransitionGuard } from "./workspace-preview-transition-guard";
import { workspaceActivityBadges } from "@openducktor/frontend-core/workspace-activity/workspace-activity-badges";
import { MOTION_EASE_OUT } from "@/components/ui/motion";

const DRAG_DISTANCE_PX = 6;

type WorkspaceRailButtonShellProps = {
  workspace: WorkspaceRecord;
  position?: number;
  dragListeners?: ReturnType<typeof useSortable>["listeners"];
  shellRef?: RefCallback<HTMLDivElement>;
  style?: CSSProperties;
  dragState: {
    isSource?: boolean;
    isOverlay?: boolean;
  };
  interactionState: {
    isSwitchingWorkspace: boolean;
  };
  onSelectWorkspace?: (workspaceId: string) => void;
};

function WorkspaceRailButtonShell({
  workspace,
  position,
  dragListeners,
  shellRef,
  style,
  dragState,
  interactionState,
  onSelectWorkspace,
}: WorkspaceRailButtonShellProps): ReactElement {
  const isDragSource = dragState.isSource === true;
  const isDragOverlay = dragState.isOverlay === true;
  const { isSwitchingWorkspace } = interactionState;
  const isInteractionDisabled = isSwitchingWorkspace && !isDragOverlay;
  const activityBadges = workspaceActivityBadges(useWorkspaceActivity(workspace.workspaceId));
  const activityBadgesId = `${useId()}-workspace-activity`;

  const isActiveWorkspace = workspace.isActive;
  // The row surface joins the sidebar. The drag preview floats free of the rail, so it has none.
  const showRowSurface = isActiveWorkspace && !isDragOverlay;

  return (
    <div
      ref={shellRef}
      data-active={isActiveWorkspace ? "true" : "false"}
      data-dragging={isDragSource ? "true" : "false"}
      style={style}
      className={cn(
        // The active row takes the sidebar surface across the full rail width, so it joins the
        // panel next to it and reads as selected whatever color its tile carries.
        "flex touch-none justify-center px-2 py-2",
        showRowSurface && "bg-sidebar",
        isDragSource && !isDragOverlay && "opacity-0",
      )}
      {...dragListeners}
    >
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className={cn(
          // The activity badge strip is positioned against the tile.
          "relative size-10 rounded-lg border-none bg-transparent p-0 shadow-none transition-none hover:bg-transparent",
          isDragOverlay && "pointer-events-none",
        )}
        aria-label={workspace.workspaceName}
        aria-describedby={activityBadges.length > 0 ? activityBadgesId : undefined}
        title={workspace.workspaceName}
        aria-disabled={isInteractionDisabled ? true : undefined}
        onMouseDown={(event: ReactMouseEvent<HTMLButtonElement>) => {
          if (isDragOverlay || isInteractionDisabled) {
            return;
          }
          event.preventDefault();
        }}
        onClick={(event: ReactMouseEvent<HTMLButtonElement>) => {
          if (isDragOverlay || isActiveWorkspace || isInteractionDisabled) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }

          onSelectWorkspace?.(workspace.workspaceId);
        }}
      >
        <WorkspaceTile workspace={workspace} size="lg" active={isActiveWorkspace} />
        {position ? (
          <PositionHint
            family="workspace"
            position={position}
            className="absolute -bottom-1 left-1/2 max-w-12 -translate-x-1/2 shadow-sm"
          />
        ) : null}
        <WorkspaceRailActivityBadges badges={activityBadges} describedById={activityBadgesId} />
      </Button>
    </div>
  );
}

function WorkspaceRunnerMenu({ workspace }: { workspace: WorkspaceRecord }) {
  const { options, runnerId, select } = useRunnerSelection(workspace);
  if (options.length < 2) return null;
  return (
    <>
      <ContextMenuLabel>Workspace runner</ContextMenuLabel>
      {options.map((runner) => (
        <ContextMenuCheckboxItem
          key={runner.runnerId}
          checked={runner.runnerId === runnerId}
          onSelect={() => select(runner.runnerId)}
        >
          <RunnerStatus runner={runner} className="text-sm text-inherit" />
        </ContextMenuCheckboxItem>
      ))}
      <ContextMenuSeparator />
    </>
  );
}

function LinkRunnerMenuItem({
  workspace,
  onSelect,
}: {
  workspace: WorkspaceRecord;
  onSelect: () => void;
}) {
  const { data } = useRunners();
  if (!data || linkableRunners(workspace, data.runners).length === 0) return null;
  return (
    <ContextMenuItem className="cursor-pointer" onSelect={onSelect}>
      <Link2 />
      Link another runner
    </ContextMenuItem>
  );
}

function SortableWorkspaceRailButton({
  workspace,
  position,
  isActiveDrag,
  isSwitchingWorkspace,
  onSelectWorkspace,
  onRequestLinkRunner,
  onRequestCloseWorkspace,
  onRequestRemoveWorkspace,
}: {
  workspace: WorkspaceRecord;
  position: number;
  isActiveDrag: boolean;
  isSwitchingWorkspace: boolean;
  onSelectWorkspace: (workspaceId: string) => void;
  onRequestLinkRunner: (workspace: WorkspaceRecord) => void;
  onRequestCloseWorkspace: (workspace: WorkspaceRecord) => void;
  onRequestRemoveWorkspace: (workspace: WorkspaceRecord) => void;
}): ReactElement {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: workspace.workspaceId,
    disabled: isSwitchingWorkspace,
    transition: {
      duration: 180,
      easing: MOTION_EASE_OUT,
    },
  });

  const button = (
    <WorkspaceRailButtonShell
      workspace={workspace}
      position={position}
      shellRef={setNodeRef}
      dragListeners={isSwitchingWorkspace ? undefined : listeners}
      dragState={{ isSource: (isDragging || isActiveDrag) && !isSwitchingWorkspace }}
      interactionState={{ isSwitchingWorkspace }}
      onSelectWorkspace={onSelectWorkspace}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
    />
  );
  // The user can only select and move No project, so it has no menu.
  if (!isEditableWorkspace(workspace)) return button;

  return (
    <ContextMenu>
      <ContextMenuTrigger className="block">{button}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-52 max-w-80">
        {workspace.checkouts.length > 1 && <WorkspaceRunnerMenu workspace={workspace} />}
        <LinkRunnerMenuItem workspace={workspace} onSelect={() => onRequestLinkRunner(workspace)} />
        <ShortcutMenuItem
          shortcutId={workspace.isActive ? "close-workspace" : undefined}
          className="cursor-pointer"
          onSelect={() => onRequestCloseWorkspace(workspace)}
        >
          <EyeOff />
          Close workspace
        </ShortcutMenuItem>
        <ShortcutMenuItem
          shortcutId={workspace.isActive ? "remove-workspace" : undefined}
          className="cursor-pointer"
          variant="destructive"
          onSelect={() => onRequestRemoveWorkspace(workspace)}
        >
          <Trash2 />
          Remove workspace
        </ShortcutMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function WorkspaceRail({
  onOpenRepositoryModal,
}: {
  onOpenRepositoryModal: () => void;
}): ReactElement {
  const { openSettings } = useSettingsModal();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { run: guardWorkspaceChange } = useWorkspacePreviewTransitionGuard();
  const {
    workspaces: workspaceRecords,
    activeWorkspace,
    incompleteRemovals,
    selectWorkspace,
    reorderWorkspaces,
    isSwitchingWorkspace,
  } = useWorkspaceState();
  const { workspaces, workspaceIds, commitDropOrder } = useWorkspaceRailOrder(workspaceRecords);
  const [lifecycleRequest, setLifecycleRequest] = useState<WorkspaceRequest | null>(null);
  const [link, setLink] = useState({ workspaceId: "", open: false });
  const linkMounted = useDialogPresence(link.open);
  const linkWorkspace = workspaces.find(({ workspaceId }) => workspaceId === link.workspaceId);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const activeDragWorkspace = activeWorkspaceId
    ? (workspaces.find((workspace) => workspace.workspaceId === activeWorkspaceId) ?? null)
    : null;
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: DRAG_DISTANCE_PX,
      },
    }),
  );

  const handleDragStart = (event: DragStartEvent): void => {
    setActiveWorkspaceId(String(event.active.id));
  };

  const handleDragCancel = (): void => {
    setActiveWorkspaceId(null);
  };

  const handleDragEnd = (event: DragEndEvent): void => {
    const draggedWorkspaceId = String(event.active.id);
    const overWorkspaceId = event.over ? String(event.over.id) : null;
    setActiveWorkspaceId(null);

    if (!overWorkspaceId) {
      return;
    }

    commitDropOrder(draggedWorkspaceId, overWorkspaceId, (nextWorkspaceIds) => {
      void reorderWorkspaces(nextWorkspaceIds).catch(() => undefined);
    });
  };

  // The clicked tile shows as active at once. The new workspace renders in the same action. Before
  // the first use of No project, only this client selects it, and the list still marks another one.
  const [shownActiveWorkspaceId, showActiveWorkspace] = useOptimistic(
    activeWorkspace && !hasRepository(activeWorkspace)
      ? activeWorkspace.workspaceId
      : (workspaces.find(({ isActive }) => isActive)?.workspaceId ?? null),
  );
  const shownWorkspace = (workspace: WorkspaceRecord): WorkspaceRecord => {
    const isActive = workspace.workspaceId === shownActiveWorkspaceId;
    return workspace.isActive === isActive ? workspace : { ...workspace, isActive };
  };

  const selectGuardedWorkspace = (workspaceId: string) => {
    if (workspaceId === shownActiveWorkspaceId) return;
    // The board has nothing to show for this workspace, so its sessions open in the same render.
    const openSessions =
      pathname === KANBAN_PATH && !hasTaskBoard({ workspaceId })
        ? () => void navigate(buildSessionsPageHref(workspaceId, "workspace"), { replace: true })
        : undefined;
    guardWorkspaceChange(
      () =>
        new Promise<boolean>((resolve) => {
          startTransition(async () => {
            showActiveWorkspace(workspaceId);
            try {
              await selectWorkspace(workspaceId, openSessions);
              resolve(true);
            } catch {
              resolve(false);
            }
          });
        }),
      undefined,
      { waitForSuccess: true },
    );
  };
  useCommandPalettePageCommands([
    ...(activeWorkspace && isEditableWorkspace(activeWorkspace)
      ? [
          {
            id: "close-workspace" as const,
            icon: Plus,
            target: { kind: "workspace" as const, key: activeWorkspace.workspaceId },
            run: () => setLifecycleRequest({ action: "close", workspace: activeWorkspace }),
          },
          {
            id: "remove-workspace" as const,
            icon: Plus,
            target: { kind: "workspace" as const, key: activeWorkspace.workspaceId },
            run: () => setLifecycleRequest({ action: "remove", workspace: activeWorkspace }),
          },
        ]
      : []),
    ...SHORTCUT_POSITIONS.map((position, index) => ({
      id: `workspace-position-${position}` as const,
      icon: Plus,
      target: { kind: "app" as const, key: "workspace-rail" },
      run: () => {
        const workspace = workspaces[index];
        if (workspace) selectGuardedWorkspace(workspace.workspaceId);
      },
    })),
    ...(["previous", "next"] as const).map((direction) => ({
      id: `workspace-${direction}` as const,
      label: `${direction} workspace`,
      icon: Plus,
      keywords: ["navigate", "workspace"],
      target: { kind: "app" as const, key: "workspace-rail" },
      run: () => {
        const index = workspaces.findIndex(
          (workspace) => workspace.workspaceId === activeWorkspace?.workspaceId,
        );
        const position =
          index < 0
            ? direction === "next"
              ? 0
              : workspaces.length - 1
            : (index + (direction === "next" ? 1 : -1) + workspaces.length) % workspaces.length;
        const workspace = workspaces[position];
        if (workspace) selectGuardedWorkspace(workspace.workspaceId);
      },
    })),
  ]);
  return (
    <>
      <aside className="workspace-rail flex h-full w-14 shrink-0 flex-col bg-workspace-rail">
        <div className="hide-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto pb-1">
          {workspaces.length > 0 ? (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              measuring={{
                droppable: {
                  strategy: MeasuringStrategy.Always,
                },
              }}
              modifiers={[restrictToVerticalAxis]}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
              onDragCancel={handleDragCancel}
            >
              <SortableContext items={workspaceIds} strategy={verticalListSortingStrategy}>
                <div className="flex flex-col">
                  {workspaces.map((workspace, index) => (
                    <div key={workspace.workspaceId} className="relative">
                      <SortableWorkspaceRailButton
                        workspace={shownWorkspace(workspace)}
                        position={index + 1}
                        isActiveDrag={activeWorkspaceId === workspace.workspaceId}
                        isSwitchingWorkspace={isSwitchingWorkspace}
                        onSelectWorkspace={selectGuardedWorkspace}
                        onRequestLinkRunner={({ workspaceId }) =>
                          setLink({ workspaceId, open: true })
                        }
                        onRequestCloseWorkspace={(workspace) =>
                          setLifecycleRequest({ action: "close", workspace })
                        }
                        onRequestRemoveWorkspace={(workspace) =>
                          setLifecycleRequest({ action: "remove", workspace })
                        }
                      />
                    </div>
                  ))}
                </div>
              </SortableContext>

              <DragOverlay
                dropAnimation={{
                  duration: 220,
                  easing: MOTION_EASE_OUT,
                }}
                zIndex={40}
              >
                {activeDragWorkspace ? (
                  <WorkspaceRailButtonShell
                    workspace={activeDragWorkspace}
                    dragState={{ isOverlay: true }}
                    interactionState={{ isSwitchingWorkspace }}
                  />
                ) : null}
              </DragOverlay>
            </DndContext>
          ) : null}

          <div className="flex flex-col items-center px-2 py-1">
            {incompleteRemovals.map((removal) => (
              <Button
                key={removal.workspace.workspaceId}
                type="button"
                size="icon"
                variant="ghost"
                className="size-10 text-destructive hover:text-destructive"
                aria-label={`Finish removing ${removal.workspace.workspaceName}`}
                title={`Finish removing ${removal.workspace.workspaceName}`}
                onClick={() => setLifecycleRequest({ action: "recovery", removal })}
              >
                <TriangleAlert className="size-5" />
              </Button>
            ))}

            <ShortcutButton
              shortcutId="open-repository"
              type="button"
              size="icon"
              variant="ghost"
              className="size-10"
              aria-label="Open repository"
              title="Open repository"
              onClick={onOpenRepositoryModal}
            >
              <Plus className="size-5" />
            </ShortcutButton>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-center gap-1 px-2 py-2">
          <ProcessesRailButton />
          <HostSwitcher
            onOpenSettings={() =>
              openSettings({ deepLink: { kind: "global", section: "remote-access" } })
            }
          />
        </div>
      </aside>
      {lifecycleRequest && (
        <WorkspaceActionDialog
          request={lifecycleRequest}
          onClose={() => setLifecycleRequest(null)}
        />
      )}
      {linkMounted && linkWorkspace ? (
        <LinkWorkspaceDialog
          open={link.open}
          workspace={linkWorkspace}
          onClose={() => setLink((current) => ({ ...current, open: false }))}
          onConfigureGit={(workspaceId) =>
            openSettings({ deepLink: { kind: "repository-git", workspaceId } })
          }
        />
      ) : null}
    </>
  );
}

type WorkspaceRequest =
  | { action: "close" | "remove"; workspace: WorkspaceRecord }
  | { action: "recovery"; removal: IncompleteWorkspaceRemoval };

function WorkspaceActionDialog({
  request,
  onClose,
}: {
  request: WorkspaceRequest;
  onClose: () => void;
}) {
  const { activeWorkspace } = useWorkspaceState();
  const { run } = useWorkspacePreviewTransitionGuard();
  const onOpenChange = (open: boolean) => {
    if (!open) onClose();
  };
  if (request.action === "recovery")
    return <WorkspaceRemovalRecoveryDialog removal={request.removal} onOpenChange={onOpenChange} />;
  const ActionDialog = request.action === "close" ? WorkspaceCloseDialog : WorkspaceRemoveDialog;
  return (
    <ActionDialog
      workspace={request.workspace}
      requestTransition={
        request.workspace.workspaceId === activeWorkspace?.workspaceId ? run : undefined
      }
      onOpenChange={onOpenChange}
    />
  );
}
