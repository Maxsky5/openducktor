import { expect, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { type ReactElement, useContext, useRef, useState } from "react";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { createWorkspaceRecordFixture } from "@/test-utils/shared-test-fixtures";
import type { ActiveWorkspace } from "@/types/state-slices";
import { KeptPageOutlet } from "./kept-page-outlet";
import { useTopLevelPageActive } from "./top-level-page-visibility";

const alpha = createWorkspaceRecordFixture({ workspaceId: "alpha", workspaceName: "Alpha" });
const beta = createWorkspaceRecordFixture({ workspaceId: "beta", workspaceName: "Beta" });

function ShellLayout({
  activeWorkspace,
  onSelectWorkspace,
}: {
  activeWorkspace: ActiveWorkspace;
  onSelectWorkspace: (workspace: ActiveWorkspace) => void;
}): ReactElement {
  const scrollRef = useRef<HTMLElement>(null);
  return (
    <ActiveWorkspaceContext.Provider
      value={{ activeWorkspace, setActiveWorkspace: () => undefined }}
    >
      <nav>
        <Link to="/kanban">Kanban link</Link>
        <Link to="/sessions?workspace=alpha&kind=task&task=t-1">Sessions link</Link>
        <Link to="/usage">Usage link</Link>
        <Link to="/workflows/wf-1">Editor link</Link>
        <button type="button" onClick={() => onSelectWorkspace(beta)}>
          Switch to beta
        </button>
      </nav>
      <main ref={scrollRef} data-testid="main-scroll">
        <KeptPageOutlet scrollContainerRef={scrollRef} />
      </main>
    </ActiveWorkspaceContext.Provider>
  );
}

test("keeps visited top-level pages mounted, freezes hidden contexts, and unmounts non-kept routes", () => {
  let editorMounts = 0;
  let editorUnmounts = 0;

  function KanbanFixture(): ReactElement {
    const workspace = useContext(ActiveWorkspaceContext)?.activeWorkspace;
    const location = useLocation();
    const [note, setNote] = useState("");
    return (
      <section data-testid="kanban-page">
        <input aria-label="Kanban filter" value={note} onChange={(e) => setNote(e.target.value)} />
        <output aria-label="Kanban workspace">{workspace?.workspaceId ?? ""}</output>
        <output aria-label="Kanban search">{location.search}</output>
      </section>
    );
  }

  function SessionsFixture(): ReactElement {
    const isActive = useTopLevelPageActive();
    const [draft, setDraft] = useState("");
    return (
      <section data-testid="sessions-page">
        <input
          aria-label="Session draft"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <output aria-label="Sessions active">{String(isActive)}</output>
      </section>
    );
  }

  function WorkflowEditorFixture(): ReactElement {
    useState(() => {
      editorMounts += 1;
    });
    const ref = useRef<HTMLDivElement | null>(null);
    return (
      <div
        ref={(node) => {
          if (ref.current !== null && node === null) editorUnmounts += 1;
          ref.current = node;
        }}
      >
        Workflow editor
      </div>
    );
  }

  const kanbanElement = <KanbanFixture />;
  const sessionsElement = <SessionsFixture />;
  const editorElement = <WorkflowEditorFixture />;

  function Harness(): ReactElement {
    const [workspace, setWorkspace] = useState<ActiveWorkspace>(alpha);
    return (
      <MemoryRouter initialEntries={["/kanban"]} useTransitions={false}>
        <Routes>
          <Route
            element={<ShellLayout activeWorkspace={workspace} onSelectWorkspace={setWorkspace} />}
          >
            <Route path="/kanban" element={kanbanElement} />
            <Route path="/sessions" element={sessionsElement} />
            <Route path="/workflows/:workflowId" element={editorElement} />
          </Route>
        </Routes>
      </MemoryRouter>
    );
  }

  const view = render(<Harness />);
  try {
    const kanbanInput = screen.getByLabelText<HTMLInputElement>("Kanban filter");
    fireEvent.change(kanbanInput, { target: { value: "keep me" } });
    expect(screen.getByLabelText("Kanban workspace").textContent).toBe("alpha");

    // Navigate to /sessions: Kanban stays mounted with frozen workspace and search.
    fireEvent.click(screen.getByRole("link", { name: "Sessions link" }));
    const sessionInput = screen.getByLabelText<HTMLInputElement>("Session draft");
    fireEvent.change(sessionInput, { target: { value: "hello" } });
    expect(screen.getByLabelText("Sessions active").textContent).toBe("true");
    expect(kanbanInput.isConnected).toBe(true);
    expect(screen.getByLabelText("Kanban search").textContent).toBe("");

    // Switching workspace while on /sessions keeps hidden Kanban frozen on alpha (never sees beta).
    fireEvent.click(screen.getByRole("button", { name: "Switch to beta" }));
    expect(screen.getByLabelText("Kanban workspace").textContent).toBe("alpha");

    // Navigate to a non-kept route (/workflows/:workflowId), then back to /kanban.
    fireEvent.click(screen.getByRole("link", { name: "Editor link" }));
    expect(screen.getByText("Workflow editor")).toBeTruthy();
    expect(screen.getByLabelText("Sessions active").textContent).toBe("false");
    expect(screen.getByLabelText("Kanban workspace").textContent).toBe("alpha");
    expect(screen.getByLabelText("Kanban search").textContent).toBe("");
    expect(editorMounts).toBe(1);

    fireEvent.click(screen.getByRole("link", { name: "Kanban link" }));
    expect(screen.queryByText("Workflow editor")).toBeNull();
    expect(editorUnmounts).toBe(1);
    expect(screen.getByLabelText("Kanban filter")).toBe(kanbanInput);
    expect(kanbanInput.value).toBe("keep me");
    expect(screen.getByLabelText("Kanban workspace").textContent).toBe("beta");

    // Returning to /sessions keeps the exact same DOM node and draft state.
    fireEvent.click(screen.getByRole("link", { name: "Sessions link" }));
    expect(screen.getByLabelText("Session draft")).toBe(sessionInput);
    expect(sessionInput.value).toBe("hello");
    expect(screen.getByLabelText("Sessions active").textContent).toBe("true");
  } finally {
    view.unmount();
  }
});

test("preserves per-page scrollTop across h-full page transitions and closes open non-modal popovers on return", () => {
  function UsageFixture(): ReactElement {
    return (
      <section>
        <Popover>
          <PopoverTrigger asChild>
            <button type="button">Usage filters</button>
          </PopoverTrigger>
          <PopoverContent>Usage filter body</PopoverContent>
        </Popover>
      </section>
    );
  }

  function SessionsFixture(): ReactElement {
    return <section>Sessions body</section>;
  }

  const usageElement = <UsageFixture />;
  const sessionsElement = <SessionsFixture />;

  function Harness(): ReactElement {
    const [workspace, setWorkspace] = useState<ActiveWorkspace>(alpha);
    return (
      <MemoryRouter initialEntries={["/usage"]} useTransitions={false}>
        <Routes>
          <Route
            element={<ShellLayout activeWorkspace={workspace} onSelectWorkspace={setWorkspace} />}
          >
            <Route path="/usage" element={usageElement} />
            <Route path="/sessions" element={sessionsElement} />
          </Route>
        </Routes>
      </MemoryRouter>
    );
  }

  const view = render(<Harness />);
  try {
    const scroller = screen.getByTestId<HTMLElement>("main-scroll");
    scroller.scrollTop = 420;
    fireEvent.scroll(scroller);

    // Open a non-modal popover on Usage, then switch to Sessions.
    fireEvent.click(screen.getByRole("button", { name: "Usage filters" }));
    expect(screen.getByText("Usage filter body")).toBeTruthy();

    // Simulate h-full clamping scroller.scrollTop to 0 during route switch to /sessions.
    scroller.scrollTop = 0;
    fireEvent.click(screen.getByRole("link", { name: "Sessions link" }));
    expect(scroller.scrollTop).toBe(0);

    // Returning to /usage restores the saved scrollTop and keeps the old popover closed.
    fireEvent.click(screen.getByRole("link", { name: "Usage link" }));
    expect(scroller.scrollTop).toBe(420);
    expect(screen.queryByText("Usage filter body")).toBeNull();
  } finally {
    view.unmount();
  }
});
