import { ArrowLeft, FolderGit2 } from "lucide-react";
import { type ReactElement, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useDialogPresence,
} from "@/components/ui/dialog";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { cn } from "@/lib/utils";
import { useWorkspaceState } from "@/state/app-state-provider";
import { FolderPickerDialog } from "./folder-picker-dialog";
import { OpenRepositoryChoices } from "./open-repository-choices";
import {
  WorkspaceCreationBackAction,
  WorkspaceCreationFields,
  WorkspaceCreationSubmitAction,
} from "./workspace-creation-form";
import { useWorkspaceCreation, type WorkspaceCreationController } from "./use-workspace-creation";
import {
  useWorkspaceCreationModels,
  useWorkspaceCreationWithRecommendedDefault,
} from "./use-workspace-creation-models";

/** `add` starts the new workspace flow. `reopen` starts on the closed workspace choices. */
export type OpenRepositoryModalView = "add" | "reopen";

type OpenRepositoryModalProps = {
  open: boolean;
  canClose: boolean;
  /** The first screen. Without it, the modal shows the choices when a closed workspace exists. */
  initialView?: OpenRepositoryModalView | undefined;
  onOpenChange: (open: boolean) => void;
  requestTransition: (
    apply: () => Promise<boolean>,
    cancel?: () => void,
    options?: { waitForSuccess?: boolean },
  ) => void;
};

export function OpenRepositoryModal(props: OpenRepositoryModalProps): ReactElement | null {
  const mounted = useDialogPresence(props.open);
  const [sessionKey, setSessionKey] = useState(0);
  const wasOpen = useRef(props.open);
  useLayoutEffect(() => {
    if (props.open && !wasOpen.current) setSessionKey((key) => key + 1);
    wasOpen.current = props.open;
  }, [props.open]);
  return mounted ? <OpenRepositoryModalSession key={sessionKey} {...props} /> : null;
}

function useGuardedWorkspaceChange(
  requestTransition: OpenRepositoryModalProps["requestTransition"],
) {
  const [isChangingWorkspace, setIsChangingWorkspace] = useState(false);
  const runWorkspaceChange = async (change: () => Promise<void>): Promise<boolean> => {
    setIsChangingWorkspace(true);
    try {
      return await new Promise<boolean>((resolve, reject) => {
        requestTransition(
          async () => {
            try {
              await change();
              resolve(true);
              return true;
            } catch (cause) {
              reject(cause);
              return false;
            }
          },
          () => resolve(false),
          { waitForSuccess: true },
        );
      });
    } finally {
      setIsChangingWorkspace(false);
    }
  };
  return { isChangingWorkspace, runWorkspaceChange };
}

function useClosedWorkspaceReopen({
  runWorkspaceChange,
  reopenWorkspace,
  onOpenChange,
  disabled,
}: {
  runWorkspaceChange: (change: () => Promise<void>) => Promise<boolean>;
  reopenWorkspace: (input: { workspaceId: string; runnerId: string }) => Promise<void>;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
}) {
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const reopenClosedWorkspace = async (workspaceId: string, runnerId: string): Promise<void> => {
    if (disabled) return;
    setSelectionError(null);
    try {
      if (!(await runWorkspaceChange(() => reopenWorkspace({ workspaceId, runnerId })))) return;
      onOpenChange(false);
    } catch (cause) {
      setSelectionError(errorMessage(cause));
    }
  };
  return { selectionError, reopenClosedWorkspace };
}

function OpenRepositoryModalFooter({
  canClose,
  canBackToWorkspaces,
  interactionLocked,
  cancellationLocked,
  showCreationFlow,
  creation,
  onClose,
  onBackToWorkspaces,
}: {
  canClose: boolean;
  canBackToWorkspaces: boolean;
  interactionLocked: boolean;
  cancellationLocked: boolean;
  showCreationFlow: boolean;
  creation: WorkspaceCreationController;
  onClose: () => void;
  onBackToWorkspaces: () => void;
}): ReactElement {
  return (
    <DialogFooter
      className="mt-0 flex-col-reverse items-stretch justify-between gap-3 border-t border-border px-6 py-4 sm:flex-row sm:items-center"
      role="group"
      aria-label="Repository actions"
    >
      <div className="flex flex-wrap gap-2">
        {canClose ? (
          <Button type="button" variant="outline" disabled={cancellationLocked} onClick={onClose}>
            Close
          </Button>
        ) : null}
        {canBackToWorkspaces &&
        showCreationFlow &&
        creation.stage === "repository" &&
        !creation.pickerOpen ? (
          <Button
            type="button"
            variant="outline"
            disabled={interactionLocked}
            onClick={onBackToWorkspaces}
          >
            <ArrowLeft data-icon="inline-start" /> Back to workspaces
          </Button>
        ) : null}
        {showCreationFlow ? <WorkspaceCreationBackAction controller={creation} /> : null}
      </div>
      {showCreationFlow ? (
        <div className="w-full sm:w-auto [&>button]:w-full">
          <WorkspaceCreationSubmitAction controller={creation} />
        </div>
      ) : null}
    </DialogFooter>
  );
}

function OpenRepositoryModalSession({
  open,
  canClose,
  initialView,
  onOpenChange,
  requestTransition,
}: OpenRepositoryModalProps): ReactElement {
  const {
    workspaces,
    closedWorkspaces,
    incompleteRemovals,
    commitWorkspaceProviderSetup,
    saveAgentModelFavorites,
    reopenWorkspace,
    resolveWorkspacePath,
    isSwitchingWorkspace,
  } = useWorkspaceState();
  const hasClosedWorkspaces = closedWorkspaces.length > 0;
  const [isCreatingWorkspace, setIsCreatingWorkspace] = useState(false);
  const { isChangingWorkspace, runWorkspaceChange } = useGuardedWorkspaceChange(requestTransition);
  const [startsWithCreationFlow] = useState(() =>
    initialView === undefined ? !hasClosedWorkspaces : initialView === "add",
  );
  const [showCreationFlow, setShowCreationFlow] = useState(startsWithCreationFlow);
  const initialPickerRequested = useRef(false);
  const configuredWorkspaces = [
    ...workspaces,
    ...closedWorkspaces,
    ...incompleteRemovals.map((removal) => removal.workspace),
  ];
  const rawCreation = useWorkspaceCreation({
    workspaces: configuredWorkspaces,
    commitWorkspaceProviderSetup,
    resolveRepoPath: resolveWorkspacePath,
    onReopenClosedWorkspace: (workspace, runnerId) =>
      reopenWorkspace({ workspaceId: workspace.workspaceId, runnerId }),
    runWorkspaceChange,
    disabled: isSwitchingWorkspace || isChangingWorkspace,
    onSubmittingChange: setIsCreatingWorkspace,
    onSuccess: () => onOpenChange(false),
  });
  useLayoutEffect(() => {
    if (initialPickerRequested.current || !startsWithCreationFlow || rawCreation.runner.isPending)
      return;
    if (rawCreation.runner.options.length !== 1 || !rawCreation.runner.ready) return;
    initialPickerRequested.current = true;
    rawCreation.openPicker();
  }, [rawCreation, startsWithCreationFlow]);
  const models = useWorkspaceCreationModels({
    checkout: rawCreation.checkout,
    active: open && showCreationFlow && rawCreation.stage === "models",
    saveAgentModelFavorites,
  });
  const creation = useWorkspaceCreationWithRecommendedDefault(rawCreation, models);
  const workspaceChangeLocked = isSwitchingWorkspace || isCreatingWorkspace || isChangingWorkspace;
  const interactionLocked = workspaceChangeLocked || creation.busy;
  const cancellationLocked = workspaceChangeLocked || !creation.canAbandon;
  const canDismiss = canClose && !cancellationLocked;
  const close = async () => {
    if (await creation.abandon()) onOpenChange(false);
  };
  const { selectionError, reopenClosedWorkspace } = useClosedWorkspaceReopen({
    runWorkspaceChange,
    reopenWorkspace,
    onOpenChange,
    disabled: interactionLocked,
  });
  let description = "Choose a runner and repository to start a workspace.";
  if (showCreationFlow)
    description = {
      repository: "Choose a folder or clone a repository on a runner.",
      provider: "Connect pull requests and work items, or skip this step.",
      information: "Choose a name and a target branch for this workspace.",
      models: "Set default models for your agents. You can change these later.",
    }[creation.stage];
  else if (hasClosedWorkspaces)
    description = "Start a new workspace or reopen one you closed earlier.";

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) onOpenChange(true);
        else if (canDismiss) void close();
      }}
    >
      <DialogContent
        className={cn(
          "grid max-h-[88vh] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0",
          showCreationFlow ? "max-w-6xl" : "max-w-4xl",
        )}
        {...(canDismiss ? {} : { closeButton: null })}
        onEscapeKeyDown={(event) => {
          if (!canDismiss) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (!canDismiss) event.preventDefault();
        }}
      >
        <DialogHeader className="border-b border-border px-6 py-5">
          <DialogTitle className="flex items-center gap-2 text-lg">
            <FolderGit2 className="size-5 text-muted-foreground" />
            Open a repository
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <DialogBody className="min-h-0 overflow-y-auto px-6 py-5">
          {showCreationFlow ? (
            <WorkspaceCreationFields controller={creation} modelSurface={models} />
          ) : (
            <OpenRepositoryChoices
              closedWorkspaces={closedWorkspaces}
              disabled={interactionLocked}
              error={selectionError}
              onChooseNew={() => {
                setShowCreationFlow(true);
                if (creation.runner.ready) creation.openPicker();
              }}
              onReopen={(workspaceId, runnerId) => {
                void reopenClosedWorkspace(workspaceId, runnerId);
              }}
            />
          )}
        </DialogBody>

        <OpenRepositoryModalFooter
          canClose={canClose}
          canBackToWorkspaces={hasClosedWorkspaces}
          interactionLocked={interactionLocked}
          cancellationLocked={cancellationLocked}
          showCreationFlow={showCreationFlow}
          creation={creation}
          onClose={() => void close()}
          onBackToWorkspaces={() => {
            void creation.abandon().then((done) => {
              if (done) setShowCreationFlow(false);
            });
          }}
        />
      </DialogContent>
      <FolderPickerDialog
        runnerId={creation.runner.runnerId}
        open={creation.pickerOpen}
        onOpenChange={(nextOpen) => (nextOpen ? creation.openPicker() : creation.closePicker())}
        title="Open repository"
        description={`Choose an existing Git repository on ${creation.runner.runner?.displayName ?? "the runner"}.`}
        confirmLabel="Use this folder"
        requireGitRepo
        onConfirm={creation.confirmRepo}
      />
    </Dialog>
  );
}
