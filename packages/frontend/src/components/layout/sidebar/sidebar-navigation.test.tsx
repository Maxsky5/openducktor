import { describe, expect, spyOn, test } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { lazy, type MouseEvent, type ReactElement, Suspense } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { agentAssetsPageLoader, usagePageLoader } from "@/pages";
import type { WorkspaceRecord } from "@openducktor/contracts";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { UNUSED_NO_PROJECT_WORKSPACE } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { SidebarFooterLinks, SidebarNavigation } from "./sidebar-navigation";

const renderLinks = (ui: ReactElement, activeWorkspace: WorkspaceRecord | null = null) =>
  render(
    <ActiveWorkspaceContext.Provider value={{ activeWorkspace, setActiveWorkspace: () => {} }}>
      {ui}
    </ActiveWorkspaceContext.Provider>,
  );

type RoutePath = "/sessions" | "/kanban";

const createSuspendedRoute = () =>
  lazy(() => new Promise<{ default: () => ReactElement }>(() => {}));

function CurrentRouteProbe(): ReactElement {
  const location = useLocation();

  return <output aria-label="Current route">{location.pathname}</output>;
}

function BackButton(): ReactElement {
  const navigate = useNavigate();

  return (
    <button type="button" onClick={() => navigate(-1)}>
      Back
    </button>
  );
}

const routeTestId = (route: RoutePath): string => `${route.slice(1)}-route`;

const BROWSER_CLICK_CASES = [
  { label: "Alt", eventInit: { altKey: true } },
  { label: "Control", eventInit: { ctrlKey: true } },
  { label: "Meta", eventInit: { metaKey: true } },
  { label: "Shift", eventInit: { shiftKey: true } },
  { label: "middle", eventInit: { button: 1 } },
] as const;

type RenderSidebarRoutingScenarioOptions = {
  initialRoute: RoutePath;
  onBeforeNavigate?: (apply: () => void, cancel?: () => void) => void;
  onSidebarClickCapture?: (event: MouseEvent<HTMLDivElement>) => void;
  suspendedRoute?: RoutePath;
};

function renderSidebarRoutingScenario({
  initialRoute,
  onBeforeNavigate,
  onSidebarClickCapture,
  suspendedRoute,
}: RenderSidebarRoutingScenarioOptions): void {
  const SuspendedRoute = suspendedRoute ? createSuspendedRoute() : null;

  const routeElement = (route: RoutePath): ReactElement => {
    if (SuspendedRoute && route === suspendedRoute) return <SuspendedRoute />;
    return <div data-testid={routeTestId(route)} />;
  };

  renderLinks(
    <MemoryRouter initialEntries={[initialRoute]} useTransitions>
      <div onClickCapture={onSidebarClickCapture}>
        <SidebarNavigation {...(onBeforeNavigate ? { onBeforeNavigate } : {})} />
      </div>
      <BackButton />
      <CurrentRouteProbe />
      <Suspense fallback={<div data-testid="route-loading" />}>
        <Routes>
          <Route path="/kanban" element={routeElement("/kanban")} />
          <Route path="/sessions" element={routeElement("/sessions")} />
        </Routes>
      </Suspense>
    </MemoryRouter>,
  );
}

describe("SidebarNavigation", () => {
  test("No project has no Kanban link", () => {
    renderLinks(
      <MemoryRouter>
        <SidebarNavigation />
      </MemoryRouter>,
      UNUSED_NO_PROJECT_WORKSPACE,
    );
    expect(screen.queryByRole("link")).toBeNull();
  });

  test("clears the link highlight when the guard cancels at once", () => {
    renderSidebarRoutingScenario({
      initialRoute: "/sessions",
      onBeforeNavigate: (_apply, cancel) => cancel?.(),
    });

    fireEvent.click(screen.getByRole("link", { name: "Kanban" }));

    expect(screen.getByLabelText("Current route").textContent).toBe("/sessions");
    expect(screen.getByRole("link", { name: "Kanban" }).className).not.toContain(
      "bg-sidebar-accent",
    );
  });

  test.each([
    ["expanded", false, "Kanban"],
    ["collapsed", true, ""],
  ] as const)("keeps an accessible Kanban link with %s sidebar labels", (_mode, compact, text) => {
    renderLinks(
      <MemoryRouter initialEntries={["/kanban"]}>
        <SidebarNavigation compact={compact} />
      </MemoryRouter>,
    );

    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Kanban" }).textContent).toBe(text);
  });

  test("shows Usage, Workflows, then Agent assets, as footer icon links", () => {
    renderLinks(
      <MemoryRouter initialEntries={["/kanban"]}>
        <SidebarFooterLinks />
      </MemoryRouter>,
    );

    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
      "Usage",
      "Workflows",
      "Agent assets",
    ]);
    expect(links.map((link) => link.textContent)).toEqual(["", "", ""]);
  });

  test("loads the code of a page when the pointer or the focus reaches its link", () => {
    const usage = spyOn(usagePageLoader, "preload").mockImplementation(() => {});
    const agentAssets = spyOn(agentAssetsPageLoader, "preload").mockImplementation(() => {});
    try {
      renderLinks(
        <MemoryRouter initialEntries={["/kanban"]}>
          <SidebarFooterLinks />
        </MemoryRouter>,
      );
      expect(usage).not.toHaveBeenCalled();

      fireEvent.pointerEnter(screen.getByRole("link", { name: "Usage" }));
      expect(usage).toHaveBeenCalledTimes(1);
      expect(agentAssets).not.toHaveBeenCalled();

      fireEvent.focus(screen.getByRole("link", { name: "Agent assets" }));
      expect(agentAssets).toHaveBeenCalledTimes(1);
    } finally {
      usage.mockRestore();
      agentAssets.mockRestore();
    }
  });

  test("selects the Workflows footer link on the editor routes of a workflow", () => {
    renderLinks(
      <MemoryRouter initialEntries={["/workflows/review-flow/versions/2"]}>
        <SidebarNavigation />
        <SidebarFooterLinks />
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: "Workflows" }).className.split(" ")).toContain(
      "bg-sidebar-active",
    );
    expect(screen.getByRole("link", { name: "Kanban" }).className).not.toContain(
      "bg-sidebar-accent",
    );
  });

  test("opens Usage from the footer icon link and marks it as the active page", () => {
    renderLinks(
      <MemoryRouter initialEntries={["/kanban"]}>
        <SidebarNavigation />
        <SidebarFooterLinks />
        <CurrentRouteProbe />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Usage" }).textContent).toBe("");

    fireEvent.click(screen.getByRole("link", { name: "Usage" }));

    expect(screen.getByLabelText("Current route").textContent).toBe("/usage");
    expect(screen.getByRole("link", { name: "Usage" }).className.split(" ")).toContain(
      "bg-sidebar-active",
    );
    expect(screen.getByRole("link", { name: "Kanban" }).className).not.toContain(
      "bg-sidebar-accent",
    );
  });

  for (const clickCase of BROWSER_CLICK_CASES) {
    test(`does not show optimistic selection for ${clickCase.label} clicks handled by the browser`, () => {
      renderSidebarRoutingScenario({ initialRoute: "/sessions", suspendedRoute: "/kanban" });

      fireEvent.click(screen.getByRole("link", { name: "Kanban" }), clickCase.eventInit);

      expect(screen.getByLabelText("Current route").textContent).toBe("/sessions");
      expect(screen.getByRole("link", { name: "Kanban" }).className).not.toContain(
        "bg-sidebar-accent",
      );
    });
  }

  test("does not show optimistic selection when another handler prevents navigation", () => {
    renderSidebarRoutingScenario({
      initialRoute: "/sessions",
      onSidebarClickCapture: (event) => event.preventDefault(),
      suspendedRoute: "/kanban",
    });

    fireEvent.click(screen.getByRole("link", { name: "Kanban" }));

    expect(screen.getByLabelText("Current route").textContent).toBe("/sessions");
    expect(screen.getByRole("link", { name: "Kanban" }).className).not.toContain(
      "bg-sidebar-accent",
    );
  });

  test("keeps focus while optimistic selection waits on a suspended target route", () => {
    renderSidebarRoutingScenario({ initialRoute: "/sessions", suspendedRoute: "/kanban" });

    const kanbanLink = screen.getByRole("link", { name: "Kanban" });
    kanbanLink.focus();
    fireEvent.click(kanbanLink);

    expect(screen.getByLabelText("Current route").textContent).toBe("/sessions");
    expect(kanbanLink.isConnected).toBe(true);
    expect(document.activeElement).toBe(kanbanLink);
    expect(kanbanLink.className).toContain("bg-sidebar-accent");
  });

  test("keeps focus when route commit replaces optimistic selection with active selection", async () => {
    renderSidebarRoutingScenario({ initialRoute: "/sessions" });

    const kanbanLink = screen.getByRole("link", { name: "Kanban" });
    kanbanLink.focus();
    fireEvent.click(kanbanLink);

    await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toBe("/kanban"));

    expect(kanbanLink.isConnected).toBe(true);
    expect(document.activeElement).toBe(kanbanLink);
    expect(kanbanLink.className).toContain("bg-sidebar-accent");
  });

  test("does not revive stale optimistic selection after browser back restores the source entry", async () => {
    renderSidebarRoutingScenario({ initialRoute: "/sessions" });

    fireEvent.click(screen.getByRole("link", { name: "Kanban" }));
    await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toBe("/kanban"));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Current route").textContent).toBe("/sessions"),
    );

    expect(screen.getByRole("link", { name: "Kanban" }).className).not.toContain(
      "bg-sidebar-accent",
    );
  });
});
