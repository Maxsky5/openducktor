import { NO_PROJECT_WORKSPACE_ID } from "@openducktor/contracts";
import { LinkWorkspaceDialog } from "@/components/features/repository/link-workspace-dialog";
import { ArrowLeft, FolderGit2, Plus, X } from "lucide-react";
import { type ReactElement, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useDialogPresence,
} from "@/components/ui/dialog";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { cn } from "@/lib/utils";
import { useWorkspaceState } from "@/state/app-state-provider";
import { useOpenNewWorkspaceSession } from "@/features/session-navigation/use-open-new-workspace-session";
import { ContinueWithoutProject } from "./continue-without-project";
import { FooterAction } from "./footer-action";
import { OpenRepositoryChoices } from "./open-repository-choices";
import {
  WorkspaceCreationBackAction,
  WorkspaceCreationStepper,
  WorkspaceCreationStep,
} from "./workspace-creation-form";
import { useWorkspaceCreation } from "./use-workspace-creation";
import {
  useWorkspaceCreationModels,
  useWorkspaceCreationDefaultModel,
} from "./use-workspace-creation-models";

/** `add` starts the new workspace flow. `reopen` starts on the closed workspace choices. */
export type OpenRepositoryModalView = "add" | "reopen";

type OpenRepositoryModalProps = {
  open: boolean;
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
  reopenWorkspace: (input: { workspaceId: string; runnerId?: string }) => Promise<void>;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
}) {
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [reopeningId, setReopeningId] = useState<string | null>(null);
  const reopenClosedWorkspace = async (
    workspaceId: string,
    runnerId: string | null,
  ): Promise<void> => {
    if (disabled) return;
    setSelectionError(null);
    setReopeningId(workspaceId);
    try {
      if (
        !(await runWorkspaceChange(() =>
          reopenWorkspace({ workspaceId, ...(runnerId && { runnerId }) }),
        ))
      )
        return;
      onOpenChange(false);
    } catch (cause) {
      setSelectionError(errorMessage(cause));
    } finally {
      setReopeningId(null);
    }
  };
  return { selectionError, reopeningId, reopenClosedWorkspace };
}

function OpenRepositoryModalFooter({
  close,
  cancel,
  children,
}: {
  close: { disabled: boolean; onClose: () => void };
  cancel?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <DialogFooter
      className="@container/actions mt-0 flex-row border-t border-border p-3 sm:px-6 sm:py-4"
      role="group"
      aria-label="Repository actions"
    >
      {cancel ?? (
        <FooterAction icon={X} label="Close" disabled={close.disabled} onClick={close.onClose} />
      )}
      <div className="ml-auto flex min-w-0 justify-end gap-2 @max-sm/actions:[&>button]:px-2 @max-xs/actions:[&>button]:text-xs">
        {children}
      </div>
    </DialogFooter>
  );
}

function OpenRepositoryModalSession({
  open,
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
    selectWorkspace,
    isSwitchingWorkspace,
  } = useWorkspaceState();
  const openNewWorkspaceSession = useOpenNewWorkspaceSession();
  const hasClosedWorkspaces = closedWorkspaces.length > 0;
  const [isCreatingWorkspace, setIsCreatingWorkspace] = useState(false);
  const { isChangingWorkspace, runWorkspaceChange } = useGuardedWorkspaceChange(requestTransition);
  const [showCreationFlow, setShowCreationFlow] = useState(() =>
    initialView === undefined ? !hasClosedWorkspaces : initialView === "add",
  );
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
  const readsModels = open && showCreationFlow && rawCreation.stage !== "repository";
  const models = useWorkspaceCreationModels({
    checkout: rawCreation.checkout,
    active: readsModels,
    saveAgentModelFavorites,
  });
  const creation = useWorkspaceCreationDefaultModel(rawCreation, models, readsModels);
  const workspaceChangeLocked = isSwitchingWorkspace || isCreatingWorkspace || isChangingWorkspace;
  const interactionLocked = workspaceChangeLocked || creation.busy;
  const cancellationLocked = workspaceChangeLocked || !creation.canAbandon;
  const canDismiss = !cancellationLocked;
  const close = async () => {
    if (await creation.abandon()) onOpenChange(false);
  };
  const { selectionError, reopeningId, reopenClosedWorkspace } = useClosedWorkspaceReopen({
    runWorkspaceChange,
    reopenWorkspace,
    onOpenChange,
    disabled: interactionLocked,
  });
  const closeAction = { disabled: cancellationLocked, onClose: () => void close() };
  const continueWithoutProject = async () => {
    if (!(await creation.abandon())) return;
    const openDraft = () => openNewWorkspaceSession(NO_PROJECT_WORKSPACE_ID, { guard: false });
    const changed = await runWorkspaceChange(() =>
      selectWorkspace(NO_PROJECT_WORKSPACE_ID, openDraft, { immediate: true }),
    );
    if (changed) onOpenChange(false);
  };
  // With an open workspace, the draft of a new session offers No project.
  const noProjectAction = workspaces.length === 0 && (
    <ContinueWithoutProject
      disabled={interactionLocked}
      onClick={() => void continueWithoutProject()}
    />
  );
  const backToWorkspaces = async () => {
    if (await creation.abandon()) setShowCreationFlow(false);
  };

  if (creation.linkWorkspace)
    return (
      <LinkWorkspaceDialog
        open={open && creation.linkOpen}
        workspace={creation.linkWorkspace}
        cloneProtocol={creation.cloneProtocol}
        onClose={creation.finishLink}
      />
    );

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && canDismiss) void close();
      }}
    >
      <DialogContent
        className={cn(
          "overflow-hidden p-0",
          // Each step, source, and provider has its own height. The height of the tallest one, which
          // shows the runner field and the folder list, keeps the buttons still.
          showCreationFlow ? "h-[calc(27rem+clamp(9rem,28dvh,18rem))] max-w-5xl" : "max-w-3xl",
        )}
        positionerClassName="max-sm:p-2"
        aria-describedby={undefined}
        closeButton={null}
        onEscapeKeyDown={(event) => {
          if (!canDismiss) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (!canDismiss) event.preventDefault();
        }}
      >
        <DialogHeader className="border-b border-border p-4 sm:px-6 sm:py-5">
          <DialogTitle className="flex items-center gap-2">
            <FolderGit2 className="size-5 text-muted-foreground" aria-hidden="true" />
            {showCreationFlow ? "New workspace" : "Open a workspace"}
          </DialogTitle>
        </DialogHeader>

        {showCreationFlow ? (
          <WorkspaceCreationStep controller={creation} models={models}>
            {({ fields, action, cancel }) => (
              <>
                <DialogBody className="min-h-0 overflow-y-auto p-4 sm:px-6 sm:py-5">
                  <div className="grid min-w-0 grid-cols-1 gap-4 sm:gap-5">
                    <WorkspaceCreationStepper controller={creation} />
                    {fields}
                  </div>
                </DialogBody>
                <OpenRepositoryModalFooter close={closeAction} cancel={cancel}>
                  {creation.stage === "repository" && hasClosedWorkspaces ? (
                    <FooterAction
                      icon={ArrowLeft}
                      label="Back"
                      disabled={interactionLocked}
                      onClick={() => void backToWorkspaces()}
                    />
                  ) : (
                    <WorkspaceCreationBackAction controller={creation} />
                  )}
                  {creation.stage === "repository" && noProjectAction}
                  {action}
                </OpenRepositoryModalFooter>
              </>
            )}
          </WorkspaceCreationStep>
        ) : (
          <>
            <DialogBody className="min-h-0 overflow-y-auto p-4 sm:px-6">
              <OpenRepositoryChoices
                closedWorkspaces={closedWorkspaces}
                disabled={interactionLocked}
                reopeningId={reopeningId}
                error={selectionError}
                onReopen={(workspaceId, runnerId) => {
                  void reopenClosedWorkspace(workspaceId, runnerId);
                }}
              />
            </DialogBody>
            <OpenRepositoryModalFooter close={closeAction}>
              {noProjectAction}
              <Button
                type="button"
                disabled={interactionLocked}
                onClick={() => setShowCreationFlow(true)}
              >
                <Plus data-icon="inline-start" /> New workspace
              </Button>
            </OpenRepositoryModalFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
