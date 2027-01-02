import { CheckoutTrustPrompt } from "@/components/features/settings/repository-sharing/checkout-trust-prompt";
import {
  useCheckoutToReview,
  useWorkspaceAccess,
} from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { DiagnosticsTrigger } from "@/components/features/diagnostics";
import { ChartSpline } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import {
  lazy,
  memo,
  type ReactElement,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router";
import type { WorkspaceRef } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  hasRepository,
  hasTaskBoard,
} from "@openducktor/frontend-core/workspaces/workspace-functions";
import {
  buildSessionNavigationHref,
  SESSIONS_QUERY_KEYS,
} from "@/features/session-navigation/sessions-route";
import { KANBAN_PATH } from "@/pages/kanban/kanban-task-link";
import { KeptPageOutlet } from "@/components/layout/kept-page-outlet";
import type { OpenRepositoryModalView } from "@/components/features/repository/open-repository-modal";
import { preloadLinkWorkspaceDialog } from "@/components/features/repository/link-workspace-dialog-loader";
import { preloadSettingsDialog } from "@/components/features/settings/settings-dialog-loader";
import { AgentChatTranscriptCacheProvider } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-cache-provider";
import { WorkspaceSidebar } from "@/components/layout/sidebar/workspace-sidebar";
import { UsageWithoutWorkspace } from "@/components/layout/usage-without-workspace";
import { WorkspaceRail } from "@/components/layout/workspace-rail";
import { useWorkspacePreviewTransitionGuard } from "@/components/layout/workspace-preview-transition-guard";
import { SessionMenuProvider } from "@/components/layout/sidebar/session-menu-provider";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { CommandPaletteProvider } from "@/features/command-palette/command-palette-provider";
import { LinkOpenMenu } from "@/components/features/link-open-menu";
import { BrowserLayer, BrowserRuntimeProvider, BrowserTabCoordinator } from "@/features/browser";
import type { CommandPaletteShell } from "@/features/command-palette/command-palette-types";
import { RecentItemsRecorder } from "@/features/command-palette/recent-items-recorder";
import { NotificationAttentionProvider } from "@/features/notifications/notification-attention";
import { VisibleSessionTargetProvider } from "@openducktor/frontend-core/sessions/navigation/visible-session-target";
import { SessionReadStateProvider } from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { useFeatureTour } from "@/features/feature-tour/feature-tour-context";
import { featureTourDialogLoader } from "@/features/feature-tour/feature-tour-dialog-loader";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import { lazyDialog } from "@/lib/lazy-dialog";
import { USAGE_PATH } from "@/pages";
import {
  useActiveWorkspace,
  useWorkspacePresence,
  useWorkspaceState,
} from "@/state/app-state-provider";
import { RetireStartedSessionDrafts } from "@/features/session-drafts/retire-started-session-drafts";
import { usePruneRemovedWorkspaceDrafts } from "@openducktor/frontend-core/drafts/use-new-workspace-session-drafts";
import { repoConfigQueryOptionsOrSkip } from "@openducktor/frontend-core/queries/workspace";
import { useRefetchFailedQueries } from "@openducktor/frontend-core/queries/use-refetch-failed-queries";
import { windowReturnVisibility } from "@/lib/window-return-visibility";
import { useShellPlatform } from "@/lib/shell-platform";

const OnboardingPage = lazy(() =>
  import("@/pages/onboarding/onboarding-page").then((module) => ({
    default: module.OnboardingPage,
  })),
);
const { Dialog: OpenRepositoryModal, preload: preloadOpenRepositoryModal } = lazyDialog(() =>
  import("@/components/features/repository/open-repository-modal").then(
    (module) => module.OpenRepositoryModal,
  ),
);

/** The first page loads before the dialogs that the user can open on it. */
const DIALOG_PRELOAD_DELAY_MS = 2_000;

/** A failed load shows when the dialog opens, because the dialog loads its chunk again. */
const preloadDialogs = (): void => {
  void Promise.allSettled([
    preloadSettingsDialog(),
    preloadOpenRepositoryModal(),
    preloadLinkWorkspaceDialog(),
  ]);
};

type AppShellSidebarPreference = "opened" | "collapsed";

const APP_SHELL_LEFT_SIDEBAR_STORAGE_KEY = "openducktor:app-shell:left-sidebar";

type RepositoryModalRequest = { open: boolean; view: OpenRepositoryModalView | undefined };

const readPersistedLeftSidebarPreference = (): AppShellSidebarPreference => {
  try {
    return globalThis.localStorage.getItem(APP_SHELL_LEFT_SIDEBAR_STORAGE_KEY) === "collapsed"
      ? "collapsed"
      : "opened";
  } catch (error) {
    console.error("[app-shell] Failed to read persisted sidebar state.", { error });
    return "opened";
  }
};

const persistLeftSidebarPreference = (preference: AppShellSidebarPreference): void => {
  try {
    globalThis.localStorage.setItem(APP_SHELL_LEFT_SIDEBAR_STORAGE_KEY, preference);
  } catch (error) {
    console.error("[app-shell] Failed to persist sidebar state.", { preference, error });
  }
};

// These read workspace state in their own components, so a workspace switch does not render the
// whole shell again.
function ActiveRepoConfigQuery(): null {
  const activeWorkspace = useActiveWorkspace();
  const target = useWorkspaceAccess(activeWorkspace);
  useQuery(repoConfigQueryOptionsOrSkip(target?.workspaceId ?? null, target?.runnerId));
  return null;
}

function ActiveCheckoutTrustPrompt(): ReactElement | null {
  const activeWorkspace = useActiveWorkspace();
  const { scope, launching } = useCheckoutToReview(activeWorkspace);
  return scope && activeWorkspace ? (
    <CheckoutTrustPrompt
      key={JSON.stringify(scope)}
      scope={scope}
      launching={launching}
      workspaceName={activeWorkspace.workspaceName}
    />
  ) : null;
}

/** Removes the drafts of removed workspaces, and the drafts whose session exists. */
function SessionDraftCleanup(): ReactElement {
  const { workspaces, closedWorkspaces } = useWorkspaceState();
  const { workspaceRecordsAreCurrent } = useWorkspacePresence();
  const openWorkspaceIds = useMemo(
    () => workspaces.map((workspace) => workspace.workspaceId),
    [workspaces],
  );
  const closedWorkspaceIds = useMemo(
    () => closedWorkspaces.map((workspace) => workspace.workspaceId),
    [closedWorkspaces],
  );
  usePruneRemovedWorkspaceDrafts({
    workspaceRecordsAreCurrent,
    openWorkspaceIds,
    closedWorkspaceIds,
  });
  return <RetireStartedSessionDrafts openWorkspaceIds={openWorkspaceIds} />;
}

function OpenRepositoryModalWhenEmpty({ onEmpty }: { onEmpty: () => void }): null {
  const { workspaces, activeWorkspace } = useWorkspaceState();
  const [params] = useSearchParams();
  // The address can name No project before its first use, such as after a reload on its draft.
  const workspaceId = activeWorkspace?.workspaceId ?? params.get(SESSIONS_QUERY_KEYS.workspace);
  const showsNoProject = workspaceId !== null && !hasRepository({ workspaceId });
  const isEmpty = workspaces.length === 0 && !showsNoProject;
  const open = useEffectEvent(onEmpty);
  useEffect(() => {
    if (isEmpty) open();
  }, [isEmpty]);
  return null;
}

const WorkspaceAppShell = memo(function WorkspaceAppShell(): ReactElement {
  const mainScrollRef = useRef<HTMLElement>(null);
  const { run: guardWorkspaceChange } = useWorkspacePreviewTransitionGuard();
  const { systemWake } = useShellPlatform();
  useRefetchFailedQueries(windowReturnVisibility, systemWake);
  useEffect(() => {
    const timer = window.setTimeout(preloadDialogs, DIALOG_PRELOAD_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const [repositoryModal, setRepositoryModal] = useState<RepositoryModalRequest>({
    open: false,
    view: undefined,
  });
  const repositoryModalMounted = useDialogPresence(repositoryModal.open);
  const [isSidebarOpen, setSidebarOpen] = useState(
    () => readPersistedLeftSidebarPreference() === "opened",
  );

  const handleRepositoryModalOpenChange = useCallback((open: boolean) => {
    setRepositoryModal((current) => ({ ...current, open }));
  }, []);

  const openRepositoryModal = useCallback((view?: OpenRepositoryModalView) => {
    setRepositoryModal({ open: true, view });
  }, []);
  const openDefaultRepositoryModal = () => openRepositoryModal();

  const changeSidebarOpen = useCallback((open: boolean) => {
    setSidebarOpen(open);
    persistLeftSidebarPreference(open ? "opened" : "collapsed");
  }, []);
  const paletteShell = useMemo<CommandPaletteShell>(
    () => ({ isSidebarOpen, setSidebarOpen: changeSidebarOpen, openRepositoryModal }),
    [changeSidebarOpen, isSidebarOpen, openRepositoryModal],
  );

  return (
    <VisibleSessionTargetProvider>
      <ActiveRepoConfigQuery />
      <ActiveCheckoutTrustPrompt />
      <SessionDraftCleanup />
      <OpenRepositoryModalWhenEmpty onEmpty={openDefaultRepositoryModal} />
      <SessionReadStateProvider visibility={documentVisibility}>
        <SessionMenuProvider>
          <CommandPaletteProvider shell={paletteShell}>
            <RecentItemsRecorder />
            <BrowserRuntimeProvider>
              <BrowserTabCoordinator />
              <div
                // Page layers stay inside the shell, so floating windows, sheets, and dialogs cover
                // every page, such as the chat composer and its goal row.
                className="app-shell relative isolate h-screen min-h-screen w-full overflow-hidden"
                data-sidebar-state={isSidebarOpen ? "open" : "collapsed"}
              >
                <div
                  className="electron-native-controls-surface absolute left-0 top-0 z-10 w-[72px] bg-sidebar"
                  aria-hidden="true"
                />
                <div className="flex h-full min-h-0 w-full">
                  <WorkspaceRail onOpenRepositoryModal={openDefaultRepositoryModal} />

                  <WorkspaceSidebar
                    isOpen={isSidebarOpen}
                    onHide={() => changeSidebarOpen(false)}
                    onShow={() => changeSidebarOpen(true)}
                    onOpenRepositoryModal={openDefaultRepositoryModal}
                  />

                  <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-sidebar">
                    <main
                      ref={mainScrollRef}
                      data-main-scroll-container="true"
                      className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
                    >
                      <AgentChatTranscriptCacheProvider>
                        <NotificationAttentionProvider>
                          <KeptPageOutlet scrollContainerRef={mainScrollRef} />
                        </NotificationAttentionProvider>
                      </AgentChatTranscriptCacheProvider>
                    </main>
                  </section>
                </div>
                <BrowserLayer />
                <LinkOpenMenu />
              </div>
            </BrowserRuntimeProvider>
          </CommandPaletteProvider>
        </SessionMenuProvider>
        {repositoryModalMounted ? (
          <OpenRepositoryModal
            open={repositoryModal.open}
            initialView={repositoryModal.view}
            onOpenChange={handleRepositoryModalOpenChange}
            requestTransition={guardWorkspaceChange}
          />
        ) : null}
      </SessionReadStateProvider>
    </VisibleSessionTargetProvider>
  );
});

function WorkspacesLoading(): ReactElement {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background text-foreground">
      <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Spinner className="size-4" />
        Loading workspaces…
      </div>
    </main>
  );
}

export const AppShell = memo(function AppShell(): ReactElement {
  const location = useLocation();
  const navigate = useNavigate();
  const { openFeatureTour } = useFeatureTour();
  const onboardingStartedWithoutWorkspaceRef = useRef(false);
  const {
    hasWorkspaces,
    hasLoadedWorkspaceList,
    isLoadingWorkspaces,
    workspaceLoadError,
    retryWorkspaces,
  } = useWorkspacePresence();
  const isOnboardingRoute = location.pathname === "/onboarding";
  const isUsageRoute = location.pathname === USAGE_PATH;

  useEffect(() => {
    const root = document.documentElement;
    const syncVisibility = (): void => {
      if (documentVisibility.isHidden()) {
        root.setAttribute("data-window-hidden", "true");
      } else {
        root.removeAttribute("data-window-hidden");
      }
    };
    syncVisibility();
    const unsubscribe = documentVisibility.subscribe(syncVisibility);
    return () => {
      unsubscribe();
      root.removeAttribute("data-window-hidden");
    };
  }, []);

  useEffect(() => {
    if (!isOnboardingRoute) {
      onboardingStartedWithoutWorkspaceRef.current = false;
    } else if (!isLoadingWorkspaces && !workspaceLoadError && !hasWorkspaces) {
      onboardingStartedWithoutWorkspaceRef.current = true;
      // The tour opens when onboarding completes.
      featureTourDialogLoader.preload();
    }
  }, [hasWorkspaces, isLoadingWorkspaces, isOnboardingRoute, workspaceLoadError]);

  const { newWorkspaceSessions: drafts } = useClientConnection().drafts;
  const completeOnboarding = useCallback(
    ({ workspaceId }: WorkspaceRef): void => {
      // A workspace without a board starts with a new session.
      const href = hasTaskBoard({ workspaceId })
        ? KANBAN_PATH
        : buildSessionNavigationHref({
            kind: "workspace_session_draft",
            workspaceId,
            draftId: drafts.ensureDraftForNewSession(workspaceId, null).id,
          });
      navigate(href, { replace: true, flushSync: true });
      // The page shows first. The onboarding page is gone, so the tour has no return target.
      openFeatureTour(null);
    },
    [drafts, navigate, openFeatureTour],
  );

  const retryWorkspaceLoad = useCallback((): void => {
    void retryWorkspaces().catch(() => undefined);
  }, [retryWorkspaces]);

  // Usage reads the history of the host, so it needs no workspace and works when the workspace
  // list fails. It waits for the list, as other pages do: a list that brings workspaces would move
  // the page into the workspace shell, and that second mount would cancel its read.
  if (isUsageRoute && !hasWorkspaces && !isLoadingWorkspaces) return <UsageWithoutWorkspace />;

  if (isLoadingWorkspaces) return <WorkspacesLoading />;

  if (workspaceLoadError && !hasLoadedWorkspaceList) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background p-4 text-foreground">
        <div
          className="flex max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-6"
          role="alert"
        >
          <h1 className="font-semibold">OpenDucktor could not load your workspaces</h1>
          <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
            {workspaceLoadError.message}
          </p>
          <Button type="button" variant="outline" onClick={retryWorkspaceLoad}>
            Retry
          </Button>
        </div>
      </main>
    );
  }

  if (isOnboardingRoute) {
    if (hasWorkspaces && !onboardingStartedWithoutWorkspaceRef.current) {
      return <Navigate to="/kanban" replace />;
    }
    return (
      <Suspense fallback={<WorkspacesLoading />}>
        <OnboardingPage
          onComplete={completeOnboarding}
          headerActions={
            <>
              <Button asChild variant="ghost" size="sm" className="max-sm:size-9 max-sm:p-0">
                <Link to={USAGE_PATH} title="Usage">
                  <ChartSpline className="size-3.5" aria-hidden="true" />
                  <span className="max-sm:sr-only">Usage</span>
                </Link>
              </Button>
              <DiagnosticsTrigger />
            </>
          }
        />
      </Suspense>
    );
  }

  if (!hasWorkspaces) {
    return <Navigate to="/onboarding" replace />;
  }

  return <WorkspaceAppShell />;
});
