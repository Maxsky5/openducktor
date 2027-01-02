import {
  Activity,
  type ContextType,
  isValidElement,
  memo,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { UNSAFE_LocationContext, useOutlet } from "react-router";
import {
  type SessionViewVisibilityBus,
  SessionViewVisibilityBusContext,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { SESSIONS_PATH } from "@/features/session-navigation/sessions-route";
import { ROUTINES_PATH } from "@/features/routines/routine-routes";
import { AGENT_ASSETS_PATH, USAGE_PATH } from "@/pages";
import { useWorkspaceScopeBindings } from "@/state/workspace-scope-bindings";
import { TopLevelPageActiveProvider } from "./top-level-page-visibility";

type LocationContextValue = ContextType<typeof UNSAFE_LocationContext>;

type KeptPageEntry = {
  pathname: string;
  element: ReactNode;
  locationContext: LocationContextValue;
};

/**
 * Primary workspace pages kept mounted after their first visit so returning to them does not
 * tear down and rebuild their DOM or lose session/board views.
 */
const KEPT_PAGE_PATHS: ReadonlySet<string> = new Set([
  "/kanban",
  SESSIONS_PATH,
  "/workflows",
  AGENT_ASSETS_PATH,
  USAGE_PATH,
  ROUTINES_PATH,
]);

function sameOutletChildren(left: ReactNode, right: ReactNode): boolean {
  if (left === right) return true;
  if (
    !isValidElement<{ children?: ReactNode }>(left) ||
    !isValidElement<{ children?: ReactNode }>(right)
  ) {
    return false;
  }
  return left.type === right.type && left.props.children === right.props.children;
}

function sameLocationAddress(
  left: LocationContextValue["location"],
  right: LocationContextValue["location"],
): boolean {
  return (
    left.pathname === right.pathname &&
    left.search === right.search &&
    left.hash === right.hash &&
    Object.is(left.state, right.state)
  );
}

const KeptSessionsPage = memo(function KeptSessionsPage({
  isActive,
  locationContext,
  element,
}: {
  isActive: boolean;
  locationContext: LocationContextValue;
  element: ReactNode;
}): ReactElement {
  // SessionsPage manages its own SessionView hiding and persistent terminal/browser hosts, so
  // keep it out of <Activity> to avoid detaching terminal viewports and re-running effects across
  // all kept SessionViews when returning to /sessions.
  return (
    <UNSAFE_LocationContext.Provider value={locationContext}>
      <TopLevelPageActiveProvider value={isActive}>
        <div
          className="h-full min-h-0"
          style={{ display: isActive ? undefined : "none" }}
          inert={!isActive}
        >
          {element}
        </div>
      </TopLevelPageActiveProvider>
    </UNSAFE_LocationContext.Provider>
  );
});

const KeptActivityPage = memo(function KeptActivityPage({
  isActive,
  locationContext,
  element,
}: {
  isActive: boolean;
  locationContext: LocationContextValue;
  element: ReactNode;
}): ReactElement {
  const scope = useWorkspaceScopeBindings(isActive);
  const isActiveRef = useRef(isActive);
  const hideVersionRef = useRef(0);
  const hideListenersRef = useRef(new Set<() => void>());
  const showListenersRef = useRef(new Set<() => void>());
  const visibilityBus = useMemo<SessionViewVisibilityBus>(
    () => ({
      isShown: () => isActiveRef.current,
      hideVersion: () => hideVersionRef.current,
      subscribeHide: (listener) => {
        hideListenersRef.current.add(listener);
        return () => {
          hideListenersRef.current.delete(listener);
        };
      },
      subscribeShow: (listener) => {
        showListenersRef.current.add(listener);
        return () => {
          showListenersRef.current.delete(listener);
        };
      },
    }),
    [],
  );
  useLayoutEffect(() => {
    const wasActive = isActiveRef.current;
    isActiveRef.current = isActive;
    if (wasActive && !isActive) {
      hideVersionRef.current += 1;
      for (const listener of hideListenersRef.current) listener();
    } else if (!wasActive && isActive) {
      for (const listener of showListenersRef.current) listener();
    }
  }, [isActive]);

  const content = (
    <UNSAFE_LocationContext.Provider value={locationContext}>
      <SessionViewVisibilityBusContext value={visibilityBus}>
        <Activity mode={isActive ? "visible" : "hidden"}>{element}</Activity>
      </SessionViewVisibilityBusContext>
    </UNSAFE_LocationContext.Provider>
  );
  return <>{scope.reduceRight<ReactNode>((children, bind) => bind(children), content)}</>;
});

function reconcileKeptPageEntries(
  entries: KeptPageEntry[],
  activePathname: string,
  locationContext: LocationContextValue,
  outlet: ReactNode,
): KeptPageEntry[] {
  if (!KEPT_PAGE_PATHS.has(activePathname) || outlet === null) return entries;
  const existingIndex = entries.findIndex((entry) => entry.pathname === activePathname);
  if (existingIndex === -1) {
    return [...entries, { pathname: activePathname, element: outlet, locationContext }];
  }
  const existing = entries[existingIndex]!;
  const nextLocationContext =
    activePathname !== SESSIONS_PATH &&
    sameLocationAddress(existing.locationContext.location, locationContext.location)
      ? existing.locationContext
      : locationContext;
  const nextElement = sameOutletChildren(existing.element, outlet) ? existing.element : outlet;
  if (nextLocationContext === existing.locationContext && nextElement === existing.element) {
    return entries;
  }
  return entries.map((entry, index) =>
    index === existingIndex
      ? { pathname: activePathname, element: nextElement, locationContext: nextLocationContext }
      : entry,
  );
}

/**
 * Keeps per-page scroll position on the shared <main> scroller via a passive scroll listener so
 * leaving a tall page (/usage, /kanban) for an h-full page (/sessions) preserves its offset
 * without forcing a synchronous layout read during route switches.
 */
function useKeptPageScrollRestoration(
  activePathname: string,
  scrollContainerRef: RefObject<HTMLElement | null>,
): void {
  const scrollTopByPathnameRef = useRef(new Map<string, number>());
  const activePathnameRef = useRef(activePathname);
  const previousPathnameRef = useRef(activePathname);
  const restoringScrollRef = useRef(false);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const handleScroll = (): void => {
      if (restoringScrollRef.current) return;
      scrollTopByPathnameRef.current.set(activePathnameRef.current, container.scrollTop);
    };
    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => container.removeEventListener("scroll", handleScroll);
  }, [scrollContainerRef]);

  useLayoutEffect(() => {
    if (previousPathnameRef.current === activePathname) return;
    previousPathnameRef.current = activePathname;
    activePathnameRef.current = activePathname;
    const container = scrollContainerRef.current;
    if (!container) return;
    restoringScrollRef.current = true;
    container.scrollTop = scrollTopByPathnameRef.current.get(activePathname) ?? 0;
    restoringScrollRef.current = false;
  }, [activePathname, scrollContainerRef]);
}

/**
 * Keeps visited top-level pages mounted inside `<WorkspaceAppShell>` while freezing each hidden
 * page's router location and workspace contexts so unrelated route or workspace changes do not
 * re-render or trigger effects in hidden pages. Non-kept routes (such as the workflow editor)
 * render directly through the active outlet and unmount on leave.
 */
export function KeptPageOutlet({
  scrollContainerRef,
}: {
  scrollContainerRef: RefObject<HTMLElement | null>;
}): ReactElement {
  const locationContext = useContext(UNSAFE_LocationContext);
  const outlet = useOutlet();
  const activePathname = locationContext.location.pathname;
  const isKeptActive = KEPT_PAGE_PATHS.has(activePathname) && outlet !== null;

  const [entries, setEntries] = useState<KeptPageEntry[]>(() =>
    reconcileKeptPageEntries([], activePathname, locationContext, outlet),
  );
  const nextEntries = reconcileKeptPageEntries(entries, activePathname, locationContext, outlet);
  if (nextEntries !== entries) {
    setEntries(nextEntries);
  }

  useKeptPageScrollRestoration(activePathname, scrollContainerRef);

  return (
    <>
      {nextEntries.map((entry) =>
        entry.pathname === SESSIONS_PATH ? (
          <KeptSessionsPage
            key={entry.pathname}
            isActive={entry.pathname === activePathname}
            locationContext={entry.locationContext}
            element={entry.element}
          />
        ) : (
          <KeptActivityPage
            key={entry.pathname}
            isActive={entry.pathname === activePathname}
            locationContext={entry.locationContext}
            element={entry.element}
          />
        ),
      )}
      {!isKeptActive ? outlet : null}
    </>
  );
}
