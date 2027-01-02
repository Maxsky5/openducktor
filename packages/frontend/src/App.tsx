import { TooltipProvider } from "@/components/ui/tooltip";
import { type ReactElement, Suspense } from "react";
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
import { createLazyView } from "@/lib/lazy-view";
import { EditorSkeleton } from "@/features/workflows/editor/editor-skeleton";
import { WorkflowEditorLayout } from "@/features/workflows/editor/chat/workflow-editor-layout";
import {
  AGENT_ASSETS_PATH,
  agentAssetsPageLoader,
  routinesPageLoader,
  USAGE_PATH,
  usagePageLoader,
  workflowEditorPageLoader,
} from "@/pages";
import { AgentAssetsPageSkeleton } from "@/pages/agent-assets/agent-assets-page-skeleton";
import { KanbanPage } from "@/pages/kanban/kanban-page";
import { NotFoundPage } from "@/pages/not-found-page";
import { ROUTINES_PATH } from "@/features/routines/routine-routes";
import { RoutinesPageSkeleton } from "@/pages/routines/routines-page-skeleton";
import { SessionsPage } from "@/pages/sessions/sessions-page";
import { WorkflowsPage } from "@/pages/workflows/workflows-page";
import { AppStateProvider } from "@/state";
import { UsagePageFrame } from "./pages/usage/usage-layout";
import { UsageHeaderSkeleton, UsagePageSkeleton } from "./pages/usage/usage-page-skeleton";

const UsagePage = createLazyView(usagePageLoader);
const RoutinesPage = createLazyView(routinesPageLoader);
const AgentAssetsPage = createLazyView(agentAssetsPageLoader);
const WorkflowEditorPage = createLazyView(workflowEditorPageLoader);

type AppRouterMode = "browser" | "hash";

type AppProps = {
  routerMode?: AppRouterMode;
};

function UsageRouteFallback(): ReactElement {
  return (
    <UsagePageFrame>
      <UsageHeaderSkeleton />
      <UsagePageSkeleton />
    </UsagePageFrame>
  );
}

function withRouteFallback(element: ReactElement, fallback: ReactElement): ReactElement {
  return <Suspense fallback={fallback}>{element}</Suspense>;
}

function AppProviders(): ReactElement {
  return (
    <ThemeProvider>
      <AppStateProvider>
        <WorkspacePreviewTransitionGuardProvider>
          {/* One provider for the app; nested providers with the same settings reuse it. */}
          <TooltipProvider>
            <ApplicationOverlays>
              <WorkspacePreviewRouteGuard />
              <Outlet />
              <AppToaster />
              <SessionChipCardHost />
            </ApplicationOverlays>
          </TooltipProvider>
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
      <Route path="/kanban" element={<KanbanPage />} />
      <Route path="/sessions" element={<SessionsPage />} />
      <Route
        path={AGENT_ASSETS_PATH}
        element={withRouteFallback(<AgentAssetsPage />, <AgentAssetsPageSkeleton />)}
      />
      <Route
        path={ROUTINES_PATH}
        element={withRouteFallback(<RoutinesPage />, <RoutinesPageSkeleton />)}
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
      <Route path="*" element={<NotFoundPage />} />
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
