import type { WorkspaceRecord } from "@openducktor/contracts";
import { MessageCirclePlus, RefreshCw, Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import { createPortal } from "react-dom";
import { workspaceSessionDraftTitle } from "@openducktor/frontend-core/drafts/new-workspace-session-draft-store";
import { useNewWorkspaceSessionDraft } from "@openducktor/frontend-core/drafts/use-new-workspace-session-drafts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { AgentChatComposer } from "@/components/features/agents/agent-chat/agent-chat-composer";
import { AgentChatSettingsProvider } from "@/components/features/agents/agent-chat/agent-chat-settings-context";
import { SessionPageHeader } from "@/components/features/agents/session-page-header";
import {
  WorkspacePicker,
  type WorkspacePickerWorkspace,
} from "@/components/features/workspace-picker/workspace-picker";
import { WorkspaceTile, type WorkspaceTileSource } from "@/components/layout/workspace-tile";
import { Button } from "@/components/ui/button";
import { HeaderChip } from "@/components/ui/header-chip";
import { useComposerDockGlide } from "@/features/session-startup/composer-dock-glide";
import { DraftStartupTranscript } from "@/features/session-startup/draft-startup-transcript";
import { useSessionWorkspaceChoices } from "@openducktor/frontend-core/workspaces/use-no-project";
import { findSessionWorkspace } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { useWorkspaceState } from "@/state/app-state-provider";
import type { ActiveWorkspace } from "@/types/state-slices";
import {
  useWorkspaceSessionDraftController,
  type WorkspaceSessionDraftViewProps,
} from "./use-workspace-session-draft-controller";
import { DraftConfigurationBar } from "./workspace-session-draft-config-bar";

function DraftStatusBanners({
  repoConfigError,
  onRetryRepoConfig,
  preSaveError,
}: {
  repoConfigError: Error | null;
  onRetryRepoConfig: () => void;
  preSaveError: Error | null;
}): ReactElement | null {
  if (!repoConfigError && !preSaveError) return null;
  return (
    <div className="mb-3 flex flex-col gap-2 px-4">
      {repoConfigError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive-border bg-destructive-surface px-3 py-2 text-xs text-destructive"
        >
          <span>Could not load workspace defaults: {errorMessage(repoConfigError)}</span>
          <Button type="button" size="sm" variant="outline" onClick={onRetryRepoConfig}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            Retry defaults
          </Button>
        </div>
      ) : null}

      {preSaveError ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive-border bg-destructive-surface px-3 py-2 text-xs text-destructive"
        >
          {errorMessage(preSaveError)}
        </p>
      ) : null}
    </div>
  );
}

function DraftWorkspaceHeading({
  workspace,
  workspaces,
  disabled,
  onSwitchWorkspace,
}: {
  workspace: ActiveWorkspace;
  workspaces: readonly WorkspaceRecord[];
  disabled: boolean;
  onSwitchWorkspace: (workspaceId: string) => void;
}): ReactElement {
  // An empty list still shows the workspace of the draft with its tile.
  const pickerWorkspaces: readonly WorkspacePickerWorkspace[] =
    workspaces.length > 0
      ? workspaces
      : [
          {
            workspaceId: workspace.workspaceId,
            workspaceName: workspace.workspaceName,
            checkouts: workspace.checkouts,
            abbreviation: null,
            tileColor: null,
          },
        ];
  return (
    <div className="mb-6 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 px-4 text-center text-xl font-semibold tracking-tight text-foreground">
      <h2>Start a new session</h2>
      <div className="inline-flex min-w-0 items-center gap-1">
        <span className="font-normal text-muted-foreground">in</span>
        <WorkspacePicker
          workspaces={pickerWorkspaces}
          value={workspace.workspaceId}
          onValueChange={onSwitchWorkspace}
          label="Workspace"
          placeholder={workspace.workspaceName}
          variant="inline"
          align="center"
          disabled={disabled}
          className="h-8 rounded-lg px-2 text-xl font-semibold tracking-tight"
        />
      </div>
    </div>
  );
}

function DraftSettingsErrorBanner({
  error,
  onRetry,
}: {
  error: Error | null;
  onRetry: () => void;
}): ReactElement | null {
  if (!error) return null;
  return (
    <div
      role="alert"
      className="flex items-center gap-3 border-b border-border bg-card px-4 py-2 text-sm"
    >
      <span className="flex-1 text-destructive">{errorMessage(error)}</span>
      <Button type="button" size="sm" variant="outline" onClick={onRetry}>
        Retry settings
      </Button>
    </div>
  );
}

function DraftComposerStage({
  workspace,
  workspaces,
  draft,
  controller,
  onSwitchWorkspace,
}: {
  workspace: ActiveWorkspace;
  workspaces: readonly WorkspaceRecord[];
  draft: WorkspaceSessionDraftViewProps["draft"];
  controller: ReturnType<typeof useWorkspaceSessionDraftController>;
  onSwitchWorkspace: (workspaceId: string) => void;
}): ReactElement {
  const { showingTranscript, isStarting, submittedComposer } = controller.startup;
  const composerDockRef = useComposerDockGlide(draft.id, showingTranscript);

  return (
    <div
      className={
        showingTranscript
          ? "flex min-h-0 flex-1 flex-col overflow-hidden"
          : // The stage sizes from its own height, because panels can take most of the window.
            "hide-scrollbar flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pb-[min(4rem,8cqh)] pt-[min(22rem,30cqh)]"
      }
    >
      {showingTranscript ? (
        <DraftStartupTranscript
          workspaceId={workspace.workspaceId}
          draftId={draft.id}
          submittedComposer={submittedComposer}
        />
      ) : null}

      <div className={showingTranscript ? "shrink-0" : "flex w-full max-w-3xl flex-col"}>
        {!showingTranscript ? (
          <>
            <DraftWorkspaceHeading
              workspace={workspace}
              workspaces={workspaces}
              disabled={isStarting}
              onSwitchWorkspace={onSwitchWorkspace}
            />

            <DraftStatusBanners
              repoConfigError={controller.banners.repoConfigError}
              onRetryRepoConfig={controller.banners.onRetryRepoConfig}
              preSaveError={controller.banners.preSaveError}
            />
          </>
        ) : null}

        <div ref={composerDockRef}>
          <AgentChatComposer model={controller.composerModel} />
        </div>

        {!showingTranscript ? (
          <div className="-mt-1.5 px-4">
            <DraftConfigurationBar
              workspace={workspace}
              choice={controller.choice}
              onSelectRunner={controller.selectRunner}
              optionsModel={controller.optionsModel}
              mcpControl={controller.mcpControl}
              disabled={isStarting}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Reads the draft here, so typing in the composer renders only the draft view and not the panels. */
export function WorkspaceSessionDraftPane({
  draftId,
  ...props
}: Omit<WorkspaceSessionDraftViewProps, "draft"> & { draftId: string }): ReactElement | null {
  const draft = useNewWorkspaceSessionDraft(draftId);
  return draft && <WorkspaceSessionDraftView {...props} draft={draft} />;
}

export function WorkspaceSessionDraftView(props: WorkspaceSessionDraftViewProps): ReactElement {
  const { workspace, draft, viewControls, headerSlot, onDiscard, onSwitchWorkspace } = props;
  const { workspaces } = useWorkspaceState();
  const workspaceChoices = useSessionWorkspaceChoices(workspaces);
  const controller = useWorkspaceSessionDraftController(props);
  const workspaceTile: WorkspaceTileSource = findSessionWorkspace(
    workspaces,
    workspace.workspaceId,
  ) ?? {
    workspaceId: workspace.workspaceId,
    workspaceName: workspace.workspaceName,
    abbreviation: null,
    tileColor: null,
  };
  const startingTitle = controller.startup.showingTranscript
    ? workspaceSessionDraftTitle(draft, controller.startup.submittedComposer)
    : null;

  const header = (
    <SessionPageHeader
      title={
        startingTitle ? (
          <h1 className="min-w-0 truncate text-sm font-semibold leading-5 text-foreground">
            {startingTitle}
          </h1>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <MessageCirclePlus
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <h1 className="min-w-0 truncate text-sm font-semibold leading-5 text-foreground">
              New session
            </h1>
            <HeaderChip>
              <WorkspaceTile workspace={workspaceTile} size="xs" className="size-4 shadow-none" />
              <span className="truncate">{workspace.workspaceName}</span>
            </HeaderChip>
          </div>
        )
      }
      actions={
        controller.startup.isStarting ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:bg-destructive-hover hover:text-destructive"
            onClick={onDiscard}
          >
            <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
            <span>Discard</span>
          </Button>
        )
      }
      openIn={null}
      viewControls={viewControls}
    />
  );
  return (
    <div className="@container-size flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-chat-background">
      {/* The header spans the panels beside this view, so it renders above them. */}
      {/* oxlint-disable-next-line architecture/require-page-occluder -- The header sits in its page slot. It is not an overlay. */}
      {headerSlot && createPortal(header, headerSlot)}

      <DraftSettingsErrorBanner
        error={controller.chatSettings.error}
        onRetry={controller.chatSettings.onRetry}
      />

      <AgentChatSettingsProvider value={controller.chatSettings.value}>
        <DraftComposerStage
          workspace={workspace}
          workspaces={workspaceChoices}
          draft={draft}
          controller={controller}
          onSwitchWorkspace={onSwitchWorkspace}
        />
      </AgentChatSettingsProvider>
    </div>
  );
}
