import { TooltipProvider } from "@/components/ui/tooltip";
import { lazy, type ReactElement, Suspense } from "react";
import {
  createBrowserRouter,
  createHashRouter,
  createRoutesFromElements,
  Navigate,
  Outlet,
  Route,
} from "react-router";
// The DOM RouterProvider gives ReactDOM.flushSync to navigations that request it.
import { RouterProvider } from "react-router/dom";
import { AppShell } from "@/components/layout/app-shell";
import { ApplicationOverlays } from "@/components/layout/application-overlays";
import { ThemeProvider } from "@/components/layout/theme-provider";
import {
  WorkspacePreviewRouteGuard,
  WorkspacePreviewTransitionGuardProvider,
} from "@/components/layout/workspace-preview-transition-guard";
import { AppToaster } from "@/components/layout/app-toaster";
import { SessionChipCardHost } from "@/components/features/agents/agent-chat/session-chip-card-host";
import { EditorSkeleton } from "@/features/workflows/editor/editor-skeleton";
import { WorkflowEditorLayout } from "@/features/workflows/editor/chat/workflow-editor-layout";
import {
  AGENT_ASSETS_PATH,
  loadedPage,
  loadNotFoundPage,
  loadAgentAssetsPage,
  loadUsagePage,
  loadWorkflowEditorPage,
  USAGE_PATH,
} from "@/pages";
import { AgentAssetsPageSkeleton } from "@/pages/agent-assets/agent-assets-page-skeleton";
import { KanbanPage } from "@/pages/kanban/kanban-page";
import { SessionsPage } from "@/pages/sessions/sessions-page";
import { WorkflowsPage } from "@/pages/workflows/workflows-page";
import { AppStateProvider } from "@/state";
import { KanbanBoardLoadingShell } from "./pages/kanban/kanban-board-loading-shell";
import { UsagePageFrame } from "./pages/usage/usage-layout";
import { UsageHeaderSkeleton, UsagePageSkeleton } from "./pages/usage/usage-page-skeleton";

const NotFoundPage = lazy(loadNotFoundPage);
const UsagePage = lazy(loadUsagePage);
const AgentAssetsPage = lazy(loadAgentAssetsPage);

const LazyWorkflowEditorPage = lazy(loadWorkflowEditorPage);

/** The editor page. A preloaded editor renders at once, without the lazy fallback. */
function WorkflowEditorPage(): ReactElement {
  const Page = loadedPage(loadWorkflowEditorPage) ?? LazyWorkflowEditorPage;
  return <Page />;
}

type AppRouterMode = "browser" | "hash";

type AppProps = {
  routerMode?: AppRouterMode;
};

function RouteFallback(): ReactElement {
  return (
    <div className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground">
      Loading page…
    </div>
  );
}

function KanbanRouteFallback(): ReactElement {
  return (
    <div className="flex h-full min-h-full min-w-0 flex-col gap-4 py-4 pl-4">
      <div className="flex items-center justify-between pr-4">
        <div className="space-y-2">
          <div className="h-6 w-32 rounded-full bg-muted" />
          <div className="h-4 w-24 rounded-full bg-muted" />
        </div>
      </div>
      <section className="relative min-h-0 min-w-0 flex-1" aria-busy="true">
        <KanbanBoardLoadingShell label="Loading tasks…" testId="kanban-route-loading-overlay" />
      </section>
    </div>
  );
}

function UsageRouteFallback(): ReactElement {
  return (
    <UsagePageFrame>
      <UsageHeaderSkeleton />
      <UsagePageSkeleton />
    </UsagePageFrame>
  );
}

function withRouteFallback(element: ReactElement, fallback?: ReactElement): ReactElement {
  return <Suspense fallback={fallback ?? <RouteFallback />}>{element}</Suspense>;
}

function AppProviders(): ReactElement {
  return (
    <ThemeProvider>
      <AppStateProvider>
        <WorkspacePreviewTransitionGuardProvider>
          <ApplicationOverlays>
            {/* One provider for the app; nested providers with the same settings reuse it. */}
            <TooltipProvider>
              <WorkspacePreviewRouteGuard />
              <Outlet />
              <AppToaster />
              <SessionChipCardHost />
            </TooltipProvider>
          </ApplicationOverlays>
        </WorkspacePreviewTransitionGuardProvider>
      </AppStateProvider>
    </ThemeProvider>
  );
}

const routes = createRoutesFromElements(
  <Route element={<AppProviders />}>
    <Route element={<AppShell />}>
      <Route path="/" element={<Navigate to="/kanban" replace />} />
      <Route path="/onboarding" element={<Navigate to="/kanban" replace />} />
      <Route path="/kanban" element={withRouteFallback(<KanbanPage />, <KanbanRouteFallback />)} />
      <Route path="/sessions" element={<SessionsPage />} />
      <Route
        path={AGENT_ASSETS_PATH}
        element={withRouteFallback(<AgentAssetsPage />, <AgentAssetsPageSkeleton />)}
      />
      <Route path={USAGE_PATH} element={withRouteFallback(<UsagePage />, <UsageRouteFallback />)} />
      <Route path="/workflows" element={<WorkflowsPage />} />
      {/* One layout for both editor routes keeps the chat panel live across workflows. */}
      <Route element={<WorkflowEditorLayout />}>
        <Route
          path="/workflows/:workflowId"
          element={withRouteFallback(<WorkflowEditorPage />, <EditorSkeleton />)}
        />
        <Route
          path="/workflows/:workflowId/versions/:version"
          element={withRouteFallback(<WorkflowEditorPage />, <EditorSkeleton />)}
        />
      </Route>
      <Route
        path="/planner"
        element={<Navigate to="/sessions?kind=task&agent=planner" replace />}
      />
      <Route path="/builder" element={<Navigate to="/sessions?kind=task&agent=build" replace />} />
      <Route path="*" element={withRouteFallback(<NotFoundPage />)} />
    </Route>
  </Route>,
);

const routers: Partial<Record<AppRouterMode, ReturnType<typeof createBrowserRouter>>> = {};

function routerForMode(mode: AppRouterMode): ReturnType<typeof createBrowserRouter> {
  if (mode === "browser") return (routers.browser ??= createBrowserRouter(routes));
  return (routers.hash ??= createHashRouter(routes));
}

export function App({ routerMode = "browser" }: AppProps): ReactElement {
  return <RouterProvider router={routerForMode(routerMode)} useTransitions={false} />;
}
