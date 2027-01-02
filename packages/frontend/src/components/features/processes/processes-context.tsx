import { browserLinkSource } from "@openducktor/frontend-core/browser/browser-links";
import { useShellPlatform } from "@/lib/shell-platform";
import { showLinkMenu } from "@/lib/link-open";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { REMOTE_PROCESSES_CAPABILITY, type RunnerSummary } from "@openducktor/contracts";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import {
  workspaceProcessQueryKeys,
  workspaceProcessesQueryOptions,
} from "@openducktor/frontend-core/queries/workspace-processes";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  memo,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation } from "react-router";
import { toast } from "sonner";
import { onlineWorkspaceRunners } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useLocalHost } from "@/components/layout/host-connection";
import { useLocalRunner } from "@/lib/use-local-runner";
import type { FloatingWindowRect } from "@/components/ui/floating-window";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import { useOpenExternalUrl } from "@/lib/open-external-url";
import { useWorkspaceScope } from "@/state/app-state-provider";
import { AmbientResourceRead } from "./resource-alerts";

/** Closed, open as a flyout beside the rail, or detached as a window that floats over the app. */
type ProcessesView = "closed" | "flyout" | "floating";

/** The task whose checkout comes first in the list. */
type ProcessesFocus = { workspaceId: string; taskId: string };

/**
 * What a reader can do with the Processes view, and the facts that change only with the workspace
 * or the host. The value stays the same while the view opens, closes, or moves, so a ports button or a
 * command that only opens the view does not render again.
 */
export type ProcessesActions = {
  activeWorkspaceId: string | null;
  /** The rail button and the shortcut open and close the view. */
  toggleProcesses(): void;
  closeProcesses(): void;
  /** Turns the flyout into a floating window at the same place. */
  detach(rect: FloatingWindowRect): void;
  /** Turns the floating window back into the flyout of the rail. */
  attach(): void;
  runners: readonly RunnerSummary[];
  showRunner: boolean;
  openUrl: (runner: RunnerSummary, url: string, workspaceId: string) => void;
};

/**
 * The Processes button of the rail. It exists before the runner loads and while the runner is
 * offline, so the other buttons of the rail do not move.
 */
type ProcessesRail = Pick<ProcessesActions, "toggleProcesses" | "closeProcesses" | "detach"> & {
  /** Opens the view, or gives the reason why it cannot open. It never closes an open view. */
  openProcesses(): string | null;
  /** Why the view cannot open. Null while the workspace and its runner load: it opens after them. */
  unavailable: string | null;
};

/** How the view shows now. */
export type ProcessesViewState = {
  view: ProcessesView;
  focus: ProcessesFocus | null;
};

/** The place and size of the floating window, kept while the app runs. */
type FloatingPlacement = {
  rect: FloatingWindowRect;
  setRect(rect: FloatingWindowRect): void;
};

/** The element that holds the list, so its popovers stay inside it for focus and clicks. */
export const PROCESSES_SURFACE = "[data-processes-surface]";

/** Processes change without host events. The open view reads them again this often. */
export const LIVE_REFRESH_MS = 2_000;

/**
 * The rail badge and the ports buttons read them this often while the view is closed. A command that
 * the user stops leaves the badge within this time.
 */
const AMBIENT_REFRESH_MS = 5_000;

const AGENT_STUDIO_PATH = "/sessions";

// Actions exist only for a connected checkout with process access.
const ActionsContext = createContext<ProcessesActions | null>(null);
const RailContext = createContext<ProcessesRail | null>(null);
const ViewStateContext = createContext<ProcessesViewState>({ view: "closed", focus: null });
const PlacementContext = createContext<FloatingPlacement | null>(null);

/** The task that Agent Studio shows, from its address. */
function useAgentStudioTaskId(): string | null {
  const location = useLocation();
  if (location.pathname !== AGENT_STUDIO_PATH) return null;
  return new URLSearchParams(location.search).get("task");
}

function useProcessLink() {
  const host = useHostConnection();
  const localHost = useLocalHost();
  const { portForwards, forwardServer } = useShellPlatform();
  const localId = useLocalRunner()?.runnerId;
  const openExternalUrl = useOpenExternalUrl();
  const openUrl = useCallback(
    (runner: RunnerSummary, url: string, workspaceId: string) => {
      if (runner.runnerId !== localId) {
        const anchor = document.activeElement?.getBoundingClientRect() ?? {
          x: innerWidth / 2,
          y: innerHeight / 2,
          width: 0,
          height: 0,
        };
        showLinkMenu(url, anchor, {
          processPort: true,
          ...browserLinkSource(
            host,
            runner,
            workspaceId,
            false,
            portForwards,
            forwardServer ?? "local",
            (text) => toast.info(text),
          ),
        });
        return;
      }
      void (async () => {
        try {
          // The web runner asks its host for the system browser, so a failure has a reason.
          if (localHost === "web") await host.client.openExternalUrl(runner.runnerId, url);
          else await openExternalUrl(url);
        } catch (error) {
          toast.error(`Could not open ${url}`, { description: errorMessage(error) });
        }
      })();
    },
    [host, localHost, openExternalUrl, localId, portForwards, forwardServer],
  );
  return openUrl;
}

/**
 * The rail and the floating window share one read per online runner.
 * Separate contexts keep window moves from rendering the list again.
 */
export function ProcessesProvider({ children }: PropsWithChildren): ReactElement {
  const { activeWorkspace, workspaces } = useWorkspaceScope();
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  const studioTaskId = useAgentStudioTaskId();
  const choice = useRunnerSelection(activeWorkspace);
  const supported = useHostCapability(REMOTE_PROCESSES_CAPABILITY);
  const runners = useMemo(() => {
    const registered = supported ? (choice.list?.runners ?? []) : [];
    const serving = new Set(
      workspaces.flatMap((workspace) =>
        onlineWorkspaceRunners(workspace, registered).map(({ runnerId }) => runnerId),
      ),
    );
    return registered.filter(({ runnerId }) => serving.has(runnerId));
  }, [choice.list, supported, workspaces]);
  const openUrl = useProcessLink();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"flyout" | "floating">("flyout");
  const [floatingRect, setFloatingRect] = useState<FloatingWindowRect | null>(null);
  const view: ProcessesView = runners.length && open ? mode : "closed";
  const focus = useMemo(
    () =>
      studioTaskId && activeWorkspaceId
        ? { workspaceId: activeWorkspaceId, taskId: studioTaskId }
        : null,
    [studioTaskId, activeWorkspaceId],
  );

  const closeProcesses = useCallback(() => {
    setOpen(false);
  }, []);
  const toggleProcesses = useCallback(() => {
    setOpen((current) => !current);
  }, []);
  const detach = useCallback((rect: FloatingWindowRect) => {
    setFloatingRect(rect);
    setMode("floating");
    setOpen(true);
  }, []);
  const attach = useCallback(() => {
    setMode("flyout");
    setOpen(true);
  }, []);
  const actions = useMemo(
    (): ProcessesActions | null =>
      runners.length
        ? {
            runners,
            showRunner: choice.showRunner,
            activeWorkspaceId,
            toggleProcesses,
            closeProcesses,
            detach,
            attach,
            openUrl,
          }
        : null,
    [
      runners,
      choice.showRunner,
      activeWorkspaceId,
      toggleProcesses,
      closeProcesses,
      detach,
      attach,
      openUrl,
    ],
  );
  const unavailable =
    !runners.length && activeWorkspace && !choice.isPending ? choice.reason : null;
  // While the runners load, the view opens after them.
  const closedReason =
    runners.length || choice.isPending
      ? null
      : (unavailable ?? "Connect a runner with a repository of an open workspace.");
  const rail = useMemo(
    () =>
      supported
        ? {
            unavailable,
            toggleProcesses,
            closeProcesses,
            detach,
            openProcesses: () => {
              if (closedReason === null) setOpen(true);
              return closedReason;
            },
          }
        : null,
    [supported, unavailable, closedReason, toggleProcesses, closeProcesses, detach],
  );
  const viewState = useMemo(() => ({ view, focus }), [view, focus]);
  const placement = useMemo(
    () => (floatingRect ? { rect: floatingRect, setRect: setFloatingRect } : null),
    [floatingRect],
  );
  return (
    <ActionsContext value={actions}>
      <RailContext value={rail}>
        <ViewStateContext value={viewState}>
          <PlacementContext value={placement}>
            {runners.map(({ runnerId }) => (
              <LiveProcessRead key={runnerId} runnerId={runnerId} open={view !== "closed"} />
            ))}
            {runners.map(({ runnerId }) => (
              <AmbientResourceRead key={runnerId} runnerId={runnerId} />
            ))}
            {children}
          </PlacementContext>
        </ViewStateContext>
      </RailContext>
    </ActionsContext>
  );
}

const resolveRefreshInterval = (
  visible: boolean,
  open: boolean,
  focused: boolean,
): number | false => {
  if (!visible) return false;
  if (open) return LIVE_REFRESH_MS;
  return focused ? AMBIENT_REFRESH_MS : false;
};

/**
 * The one read that refreshes the shared list. Other readers only watch the cache. The open view
 * reads while the app shows, including on an unfocused monitor. The badge and the ports buttons
 * read only while the app has focus, and the query reads again at once when visibility or focus
 * comes back.
 */
const LiveProcessRead = memo(function LiveProcessRead({
  open,
  runnerId,
}: {
  open: boolean;
  runnerId: string;
}): null {
  const [visible, setVisible] = useState(() => !documentVisibility.isHidden());
  const [focused, setFocused] = useState(() => document.hasFocus());
  const { refetch } = useQuery({
    ...workspaceProcessesQueryOptions(runnerId),
    refetchInterval: resolveRefreshInterval(visible, open, focused),
  });
  useEffect(() => {
    const unsubscribeVisibility = documentVisibility.subscribe(() => {
      const nextVisible = !documentVisibility.isHidden();
      setVisible(nextVisible);
      if (nextVisible && (open || document.hasFocus())) {
        void refetch();
      }
    });
    const onFocus = () => {
      setFocused(true);
      if (!documentVisibility.isHidden()) {
        void refetch();
      }
    };
    const onBlur = () => {
      setFocused(false);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      unsubscribeVisibility();
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, [open, refetch]);
  useRefreshWhenWorkspacesClose(runnerId);
  return null;
});

/** A closed workspace leaves the list at once, and the list reads the processes again. */
function useRefreshWhenWorkspacesClose(runnerId: string): void {
  const queryClient = useQueryClient();
  const { workspaces } = useWorkspaceScope();
  const ids = useMemo(() => new Set(workspaces.map((entry) => entry.workspaceId)), [workspaces]);
  const previous = useRef(ids);
  useEffect(() => {
    const closed = [...previous.current].some((id) => !ids.has(id));
    previous.current = ids;
    if (closed)
      void queryClient.invalidateQueries({ queryKey: workspaceProcessQueryKeys.list(runnerId) });
  }, [ids, queryClient, runnerId]);
}

/** The actions of the Processes view, or null without a selected checkout. */
export function useProcessesActions(): ProcessesActions | null {
  return use(ActionsContext);
}

/** The Processes button of the rail, or null on a host without process access. */
export function useProcessesRail(): ProcessesRail | null {
  return use(RailContext);
}

/** How the Processes view shows now. Closed without a selected checkout. */
export function useProcessesViewState(): ProcessesViewState {
  return use(ViewStateContext);
}

/** The place and size of the floating window. Only the window reads it. */
export function useFloatingPlacement(): FloatingPlacement | null {
  return use(PlacementContext);
}
