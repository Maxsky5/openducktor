import { afterEach, expect, mock, test } from "bun:test";
import {
  REMOTE_ROUTINES_CAPABILITY,
  ROUTINE_HISTORY_LIMIT,
  type Routine,
} from "@openducktor/contracts";
import { type HostClient, HostInvokeError } from "@openducktor/host-client";
import {
  createRoutineFixture,
  createRoutineRunFixture,
} from "@openducktor/frontend-core/test-support/routine-fixture";
import { createWorkspaceRecordFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppToaster } from "@/components/layout/app-toaster";
import {
  type WorkspaceDialogRequest,
  WorkspaceDialogsContext,
} from "@/components/layout/workspace-dialogs-context";
import { QueryProvider } from "@/test-utils/query-provider";
import { createWorkspaceStateFixture } from "@/test-utils/shared-test-fixtures";
import { WorkspaceProviders } from "@/test-utils/workspace-providers";
import { RoutinesPage } from "./routines-page";

afterEach(cleanup);

const workspaces = [
  createWorkspaceRecordFixture({ workspaceId: "repo", workspaceName: "fieldnotes" }),
  createWorkspaceRecordFixture({ workspaceId: "other", workspaceName: "toolbox" }),
];

function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="Address">{`${pathname}${search}`}</output>;
}

const renderPage = ({
  address = "/routines",
  routines = [createRoutineFixture()],
  client = {},
  supported = true,
}: {
  address?: string;
  routines?: Routine[];
  client?: Partial<HostClient>;
  supported?: boolean;
} = {}) => {
  const openWorkspaceDialog = mock((_request: WorkspaceDialogRequest) => {});
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: (capability) => supported || capability !== REMOTE_ROUTINES_CAPABILITY,
      client: {
        routinesList: async () => routines,
        routineRunsList: async () => [],
        routineHistoryList: async () => [],
        customAgentRoleList: async () => [],
        ...client,
      },
    }),
  });
  render(
    <MemoryRouter initialEntries={[address]}>
      <QueryProvider connection={connection}>
        <WorkspaceProviders
          value={createWorkspaceStateFixture({ workspaces, activeWorkspace: workspaces[0]! })}
        >
          <WorkspaceDialogsContext value={{ openWorkspaceDialog }}>
            <TooltipProvider>
              <RoutinesPage />
              <Address />
              <AppToaster />
            </TooltipProvider>
          </WorkspaceDialogsContext>
        </WorkspaceProviders>
      </QueryProvider>
    </MemoryRouter>,
  );
  return { openWorkspaceDialog };
};

const address = () => screen.getByRole("status", { name: "Address" }).textContent;

test("the list shows the next run and why a run did not start", async () => {
  renderPage({
    routines: [
      createRoutineFixture({
        lastRun: createRoutineRunFixture({
          result: "missed",
          reason: { code: "host_unavailable", message: "OpenDucktor did not run." },
          session: null,
        }),
      }),
      createRoutineFixture({
        id: "routine-2",
        workspaceId: "other",
        state: "paused",
        nextRunAt: null,
        settings: { name: "Weekly audit", runnerId: null },
      }),
    ],
  });
  const first = (await screen.findByText("Morning review")).closest("li")!;
  expect(within(first).getAllByTitle("Tue, Jan 5 at 08:00 · Europe/Paris").length).toBeGreaterThan(
    0,
  );
  expect(within(first).getByRole("img", { name: "Missed" })).toBeDefined();
  expect(within(first).getByText("OpenDucktor did not run.")).toBeDefined();
  const second = screen.getByText("Weekly audit").closest("li")!;
  expect(within(second).getAllByText("Needs a runner").length).toBeGreaterThan(0);
  expect(within(second).getByText("toolbox")).toBeDefined();
});

test("the workspace in the address limits the list", async () => {
  renderPage({
    address: "/routines?workspace=other",
    routines: [
      createRoutineFixture(),
      createRoutineFixture({ id: "b", workspaceId: "other", settings: { name: "Weekly audit" } }),
    ],
  });
  await screen.findByText("Weekly audit");
  expect(screen.queryByText("Morning review")).toBeNull();
});

test("the history opens the session of a run, and an archived one in Archived sessions", async () => {
  const { openWorkspaceDialog } = renderPage({
    address: "/routines?routine=routine-1",
    client: {
      routineRunsList: async () => [
        createRoutineRunFixture({
          id: "run-3",
          result: "skipped",
          startedAt: null,
          session: null,
          reason: {
            code: "previous_run_active",
            message: "An earlier session still works.",
          },
          // Its own run is older than the history.
          blockingSession: { id: "session-2", archived: false },
        }),
        createRoutineRunFixture({ id: "run-1", session: { id: "session-1", archived: true } }),
      ],
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Open archived session" }));
  expect(openWorkspaceDialog.mock.calls[0]?.[0]).toMatchObject({
    kind: "archived_chats",
    sessionId: "session-1",
  });
  fireEvent.click(screen.getByRole("button", { name: "Open earlier session" }));
  expect(address()).toBe("/sessions?workspace=repo&kind=workspace&session=session-2");
});

test("the history mixes the runs of every Routine and opens their sessions", async () => {
  renderPage({
    routines: [
      createRoutineFixture({ workspaceId: "other" }),
      createRoutineFixture({ id: "b", workspaceId: "other", settings: { name: "Weekly audit" } }),
    ],
    client: {
      routineHistoryList: async () => [
        createRoutineRunFixture({
          id: "run-2",
          routineId: "b",
          result: "failed",
          reason: { code: "launch_failed", message: "The model is disabled." },
          session: null,
        }),
        createRoutineRunFixture(),
      ],
    },
  });
  await screen.findByRole("switch", { name: "Weekly audit is active" });
  fireEvent.click(screen.getByRole("radio", { name: "History" }));
  // No wait: the first frame of the history has its runs.
  const failed = screen.getByRole("link", { name: "Weekly audit" }).closest("li")!;
  expect(within(failed).getByText("Failed. The model is disabled.")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Open session" }));
  expect(address()).toBe("/sessions?workspace=other&kind=workspace&session=session-1");
});

test.each([
  { allRuns: 2, title: "filters the runs that the page has" },
  { allRuns: ROUTINE_HISTORY_LIMIT, title: "reads the older runs of a workspace past the limit" },
])("the history of one workspace $title", async ({ allRuns }) => {
  const older = createRoutineRunFixture({ id: "older", result: "missed", session: null });
  renderPage({
    address: "/routines?view=history&workspace=repo",
    routines: [
      createRoutineFixture(),
      createRoutineFixture({ id: "b", workspaceId: "other", settings: { name: "Weekly audit" } }),
    ],
    client: {
      routineHistoryList: async ({ workspaceId }) =>
        workspaceId === null
          ? Array.from({ length: allRuns }, (_, index) =>
              createRoutineRunFixture({ id: `run-${index}`, routineId: index ? "b" : "routine-1" }),
            )
          : [createRoutineRunFixture({ id: "run-0" }), older],
    },
  });
  await screen.findByRole("img", { name: allRuns > 2 ? "Missed" : "Started" });
  expect(screen.getAllByRole("link", { name: "Morning review" })).toHaveLength(allRuns > 2 ? 2 : 1);
  expect(screen.queryByText("Weekly audit")).toBeNull();
});

test("the switch of a row pauses its Routine", async () => {
  const routineSetPaused = mock(async () =>
    createRoutineFixture({ state: "paused", nextRunAt: null }),
  );
  renderPage({ client: { routineSetPaused } });
  fireEvent.click(await screen.findByRole("switch", { name: "Morning review is active" }));
  await waitFor(() =>
    expect(routineSetPaused).toHaveBeenCalledWith({
      workspaceId: "repo",
      routineId: "routine-1",
      paused: true,
    }),
  );
  expect(address()).toBe("/routines");
});

test("a link to a deleted Routine says so", async () => {
  renderPage({ address: "/routines?routine=gone" });
  expect(await screen.findByText("This Routine was deleted")).toBeDefined();
});

test("Delete asks first, then removes the Routine and closes its details", async () => {
  const routineDelete = mock(async () => {});
  renderPage({ address: "/routines?routine=routine-1", client: { routineDelete } });
  fireEvent.pointerDown(
    await screen.findByRole("button", { name: "More actions for Morning review" }),
    { button: 0, pointerType: "mouse" },
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const confirm = await screen.findByRole("button", { name: "Delete Routine" });
  expect(routineDelete).not.toHaveBeenCalled();
  expect(screen.getByText("Its sessions and their worktrees")).toBeDefined();
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(routineDelete).toHaveBeenCalledWith({ workspaceId: "repo", routineId: "routine-1" }),
  );
  await waitFor(() => expect(address()).toBe("/routines"));
});

test("Run now shows why it cannot start", async () => {
  renderPage({
    address: "/routines?routine=routine-1",
    client: {
      routineRunNow: async () => {
        throw new HostInvokeError("An earlier session still works.");
      },
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Run now" }));
  expect(await screen.findByText("An earlier session still works.")).toBeDefined();
});

test("a host without Routines says what to do", () => {
  renderPage({ supported: false });
  expect(screen.getByText(/Update the server to use them/)).toBeDefined();
});
