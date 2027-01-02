import { expect, mock, test } from "bun:test";
import {
  type MachineResources,
  type RunnersListResult,
  type WorkspaceProcessList,
  type WorkspaceProcessStopRequest,
  type WorkspaceProcessStopResponse,
  type WorkspaceProcessStopResult,
} from "@openducktor/contracts";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { AppToaster } from "@/components/layout/app-toaster";
import { HostConnectionProvider } from "@/components/layout/host-connection";
import { FloatingWindowLayer } from "@/components/ui/floating-window";
import { WorkspaceScopeContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { QueryProvider } from "@/test-utils/query-provider";
import { createWorkspaceRecordFixture } from "@/test-utils/shared-test-fixtures";
import {
  machineDiskFixture,
  machineResourcesFixture,
  memoryAlertFixture,
} from "@openducktor/frontend-core/test-support/machine-resources-fixture";
import { useState } from "react";
import { ProcessesProvider, useProcessesRail } from "./processes-context";
import { ProcessesFloatingWindow, ProcessesRailButton } from "./processes-surfaces";
import { TaskServerPortsMenu } from "./task-server-links";
import { UNUSED_NO_PROJECT_WORKSPACE } from "@openducktor/frontend-core/workspaces/workspace-functions";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  withRunnerResources,
  testTwoRunnerWorkspace,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";

const workspace = createWorkspaceRecordFixture({
  workspaceId: "repo",
  workspaceName: "Repo",
  checkouts: testWorkspaceRecordCheckouts("/repo"),
});
const otherWorkspace = createWorkspaceRecordFixture({
  workspaceId: "other",
  workspaceName: "Other",
  checkouts: testWorkspaceRecordCheckouts("/other"),
});

const processes = (): WorkspaceProcessList => ({
  issues: [],
  groups: [
    {
      workspaceId: "repo",
      workspaceName: "Repo",
      checkoutPath: "/worktrees/task-1",
      kind: "worktree",
      owners: [{ kind: "task", workspaceId: "repo", taskId: "task-1", title: "Add login" }],
      processes: [
        {
          processRef: "40:400",
          pid: 40,
          name: "pnpm",
          command: "pnpm dev",
          directory: "apps/web",
          stop: { allowed: true, requiresPidReuseAcknowledgment: false, forced: false },
          listeners: [],
        },
        {
          processRef: "41:410",
          pid: 41,
          name: "node",
          command: "node /worktrees/task-1/apps/web/node_modules/.bin/../vite/bin/vite.js",
          parentRef: "40:400",
          directory: "apps/web",
          stop: { allowed: true, requiresPidReuseAcknowledgment: true, forced: false },
          listeners: [
            {
              address: "127.0.0.1",
              port: 5173,
              browser: { kind: "link", url: "http://127.0.0.1:5173/", suggested: true },
            },
          ],
        },
      ],
    },
    {
      workspaceId: "repo",
      workspaceName: "Repo",
      checkoutPath: "/worktrees/empty",
      kind: "worktree",
      owners: [{ kind: "task", workspaceId: "repo", taskId: "task-2", title: "Fix logout" }],
      processes: [],
    },
    {
      workspaceId: "other",
      workspaceName: "Other",
      checkoutPath: "/other",
      kind: "repository",
      owners: [],
      processes: [
        {
          processRef: "60:600",
          pid: 60,
          name: "docker",
          command: "docker compose up",
          directory: "",
          stop: { allowed: true, requiresPidReuseAcknowledgment: false, forced: false },
          listeners: [],
        },
      ],
    },
  ],
});

/** Opens the view as the **Open** action of a notification does. */
function OpenProcessesButton() {
  const rail = useProcessesRail();
  const [reason, setReason] = useState<string | null>(null);
  return (
    <button type="button" onClick={() => setReason(rail?.openProcesses() ?? null)}>
      Open from a notification {reason}
    </button>
  );
}

const mount = (
  input: {
    route?: string;
    assigned?: string;
    active?: typeof workspace;
    list?: () => Promise<WorkspaceProcessList>;
    stop?: () => Promise<WorkspaceProcessStopResult>;
    runners?: () => Promise<RunnersListResult>;
    resources?: (runnerId: string) => Promise<MachineResources>;
  } = {},
) => {
  const active = input.active ?? workspace;
  const workspaceProcessesList = mock(input.list ?? (async () => processes()));
  const stopOne = input.stop ?? (async () => ({ kind: "stopped" as const }));
  // The host gives each process of the request the same result.
  const workspaceProcessStop = mock(
    async (request: WorkspaceProcessStopRequest): Promise<WorkspaceProcessStopResponse> => {
      const result = await stopOne();
      return { results: request.processRefs.map((processRef) => ({ processRef, result })) };
    },
  );
  const runnerResourcesRead = mock(input.resources ?? (async () => machineResourcesFixture()));
  const openExternalUrl = mock(async (_runnerId: string, _url: string) => {});
  const connection = createTestClientConnection({
    client: {
      workspaceProcessesList,
      workspaceProcessStop,
      openExternalUrl,
      runnerResourcesRead,
      runnersList: input.runners ?? (async () => testRunnersList()),
    },
  });
  const view = render(
    <MemoryRouter initialEntries={[input.route ?? "/kanban"]}>
      <QueryProvider connection={connection}>
        <HostConnectionProvider
          selection={{
            target: { kind: "local" },
            localHost: "web",
            confirm: async (endpoint) => endpoint,
            select: async () => {},
            disconnect: async () => {},
          }}
          connection={undefined}
        >
          <WorkspaceScopeContext.Provider
            value={{ workspaces: [active, otherWorkspace], activeWorkspace: active }}
          >
            <FloatingWindowLayer>
              <ProcessesProvider>
                <AppToaster />
                <ProcessesRailButton />
                <header aria-label="Session of a task with a port">
                  <TaskServerPortsMenu taskId="task-1" runnerId={input.assigned} />
                </header>
                <header aria-label="Session of a task without a port">
                  <TaskServerPortsMenu taskId="task-2" />
                </header>
                <ProcessesFloatingWindow />
                <OpenProcessesButton />
              </ProcessesProvider>
            </FloatingWindowLayer>
          </WorkspaceScopeContext.Provider>
        </HostConnectionProvider>
      </QueryProvider>
    </MemoryRouter>,
  );
  /** Opens the flyout with the rail button, once the badge shows the read. */
  const openFlyout = async () => {
    fireEvent.click(
      await view.findByRole("button", { name: /^Processes, \d+ commands? running$/ }),
    );
    return view.findByRole("dialog", { name: "Processes" });
  };
  return {
    view,
    openFlyout,
    workspaceProcessesList,
    workspaceProcessStop,
    openExternalUrl,
    runnerResourcesRead,
  };
};

/** Changes the rows of the first checkout. */
const withRows = (change: (list: WorkspaceProcessList) => void) => async () => {
  const list = processes();
  change(list);
  return list;
};

const STOP_COMMAND = "Stop pnpm dev";
const COMMAND = "apps/web pnpm dev";

test("counts the running commands on the rail and lists them in a flyout", async () => {
  const { view, openFlyout } = mount();
  expect(await view.findByRole("button", { name: "Processes, 2 commands running" })).toBeTruthy();
  const flyout = await openFlyout();
  // The toolbar shows the count while the view is open, so the badge hides.
  expect(view.getByRole("button", { name: "Processes, 2 commands running" }).textContent).toBe("");
  const group = within(flyout).getByRole("region", { name: "Add login" });
  expect(within(group).getByRole("button", { name: COMMAND })).toBeTruthy();
  // A checkout without processes does not show.
  expect(within(flyout).queryByRole("region", { name: "Fix logout" })).toBeNull();
});

test("the commands of a No project session show under the title of the session", async () => {
  const noProject = { ...UNUSED_NO_PROJECT_WORKSPACE, isActive: true };
  const { openFlyout } = mount({
    active: noProject,
    list: withRows((list) => {
      const [group] = list.groups;
      if (!group) throw new Error("The list has no group.");
      list.groups = [
        {
          ...group,
          workspaceId: noProject.workspaceId,
          workspaceName: noProject.workspaceName,
          checkoutPath: "/data/session-folders/notes",
          kind: "session_folder",
          owners: [
            {
              kind: "workspace_session",
              workspaceId: noProject.workspaceId,
              sessionId: "notes",
              title: "Write notes",
            },
          ],
        },
      ];
    }),
  });
  const group = within(await openFlyout()).getByRole("region", { name: "Write notes" });
  expect(within(group).getByText("No project")).toBeTruthy();
});

test("the task and the Processes view keep the online checkout when the selected runner goes offline", async () => {
  const { list, checkouts, remote } = testTwoRunnerWorkspace();
  list.runners[0]!.status = "offline";
  const { view, openFlyout, workspaceProcessesList } = mount({
    active: { ...workspace, checkouts },
    assigned: remote.runnerId,
    runners: async () => list,
  });
  expect(await view.findByRole("button", { name: "1 port running" })).toBeTruthy();
  const flyout = await openFlyout();
  expect(within(flyout).getByRole("button", { name: COMMAND })).toBeTruthy();
  expect(workspaceProcessesList).toHaveBeenCalledWith(remote.runnerId, expect.anything());
});

test("shows both runner lists even when their checkout paths and ports match", async () => {
  const { list, checkouts } = testTwoRunnerWorkspace();
  const { view, openFlyout } = mount({
    active: { ...workspace, checkouts },
    runners: async () => list,
  });
  expect(await view.findByRole("button", { name: "2 ports running" })).toBeTruthy();
  const flyout = await openFlyout();
  expect(within(flyout).getAllByRole("button", { name: COMMAND })).toHaveLength(2);
});

test("the rail shows its button before the runner loads, and an early press opens the view", async () => {
  const runners = Promise.withResolvers<RunnersListResult>();
  const { view } = mount({ runners: () => runners.promise });
  const button = view.getByRole("button", { name: "Processes" });
  expect(button.getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(button);
  expect(view.queryByRole("dialog")).toBeNull();
  await act(async () => runners.resolve(testRunnersList()));
  const flyout = await view.findByRole("dialog", { name: "Processes" });
  expect(await within(flyout).findByRole("button", { name: COMMAND })).toBeTruthy();
});

test("the rail button of an offline runner stays and gives the reason", async () => {
  const list = testRunnersList();
  list.runners[0]!.status = "offline";
  const { view } = mount({ runners: async () => list });
  const button = await view.findByTitle("Runner offline. Reconnect This computer to continue.");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("false");
});

test("reads the list again when the app window gets the focus back", async () => {
  const { view, workspaceProcessesList } = mount();
  await view.findByRole("button", { name: "Processes, 2 commands running" });
  const reads = workspaceProcessesList.mock.calls.length;
  window.dispatchEvent(new FocusEvent("focus"));
  await waitFor(() => expect(workspaceProcessesList.mock.calls.length).toBeGreaterThan(reads));
});

test("reads at once when the view opens, and waits for that read before it shows no processes", async () => {
  const fresh = Promise.withResolvers<WorkspaceProcessList>();
  let reads = 0;
  const { view } = mount({
    list: () => (++reads === 1 ? Promise.resolve({ groups: [], issues: [] }) : fresh.promise),
  });
  // The first read finds no processes, and its list stays in the cache.
  await waitFor(() => expect(reads).toBe(1));
  await act(async () => {});
  fireEvent.click(view.getByRole("button", { name: "Processes" }));
  const flyout = await view.findByRole("dialog", { name: "Processes" });
  expect(reads).toBe(2);
  expect(within(flyout).getByRole("status", { name: "Reading processes" })).toBeTruthy();
  expect(within(flyout).queryByText("No running processes")).toBeNull();
  await act(async () => fresh.resolve(processes()));
  expect(await within(flyout).findByRole("button", { name: COMMAND })).toBeTruthy();
  expect(within(flyout).queryByRole("status", { name: "Reading processes" })).toBeNull();
});

test("shows the task that the user works on first and folds the other workspaces", async () => {
  const { openFlyout } = mount({ route: "/sessions?task=task-1" });
  const flyout = await openFlyout();
  const sections = within(flyout).getAllByRole("region");
  const [first] = sections.filter((section) => section.tagName === "SECTION");
  expect(first?.getAttribute("aria-label")).toBe("Add login");
  expect(within(flyout).getByText("This task")).toBeTruthy();
  const other = within(flyout).getByRole("region", { name: "Other" });
  const header = within(other).getByRole("button", { name: /Other/ });
  expect(header.getAttribute("aria-expanded")).toBe("false");
  expect(within(other).queryByRole("button", { name: "docker compose up" })).toBeNull();
});

test("counts the task ports in the session header and opens one from its list", async () => {
  const { view, openExternalUrl } = mount();
  const header = view.getByRole("banner", { name: "Session of a task with a port" });
  fireEvent.click(await within(header).findByRole("button", { name: "1 port running" }));
  const list = await view.findByRole("dialog", { name: "Ports of this task" });
  fireEvent.click(within(list).getByRole("button", { name: /^Open http:\/\/127\.0\.0\.1:5173\// }));
  await waitFor(() =>
    expect(openExternalUrl).toHaveBeenCalledWith(TEST_RUNNER_ID, "http://127.0.0.1:5173/"),
  );
  const empty = view.getByRole("banner", { name: "Session of a task without a port" });
  expect(empty.childElementCount).toBe(0);
});

test("detaches the list into a floating window and attaches it back to the rail", async () => {
  const { view, openFlyout } = mount();
  const flyout = await openFlyout();
  fireEvent.click(within(flyout).getByRole("button", { name: "Detach into a floating window" }));
  const window = await view.findByRole("dialog", { name: "Processes" });
  expect(window.tagName).toBe("DIALOG");
  expect(window.hasAttribute("open")).toBe(true);
  expect(within(window).getByRole("button", { name: COMMAND })).toBeTruthy();
  // The window stays when the user clicks elsewhere in the app.
  fireEvent.pointerDown(document.body);
  expect(view.getByRole("dialog", { name: "Processes" })).toBe(window);
  // The rail button closes it, and opens it again as a window.
  const rail = view.getByRole("button", { name: /^Processes, / });
  fireEvent.click(rail);
  await waitFor(() => expect(view.queryByRole("dialog", { name: "Processes" })).toBeNull());
  fireEvent.click(rail);
  const reopened = await view.findByRole("dialog", { name: "Processes" });
  expect(reopened.hasAttribute("data-floating-window")).toBe(true);
  fireEvent.click(within(reopened).getByRole("button", { name: "Attach to the rail" }));
  await waitFor(() =>
    expect(
      view.getByRole("dialog", { name: "Processes" }).hasAttribute("data-floating-window"),
    ).toBe(false),
  );
});

test("opens a command to show each process below the process that started it", async () => {
  const { openFlyout } = mount();
  const flyout = await openFlyout();
  fireEvent.click(within(flyout).getByRole("button", { name: COMMAND }));
  const details = await within(flyout).findByRole("list", { name: "Processes of pnpm dev" });
  expect(within(details).getByText("41")).toBeTruthy();
  const vite = within(details).getByTitle(
    "node /worktrees/task-1/apps/web/node_modules/.bin/../vite/bin/vite.js",
  );
  expect(vite.textContent).toBe("node vite/bin/vite.js");
});

test("stops a command with every process that it started", async () => {
  const { view, openFlyout, workspaceProcessStop } = mount();
  const flyout = await openFlyout();
  await act(async () =>
    fireEvent.click(within(flyout).getByRole("button", { name: STOP_COMMAND })),
  );
  const confirm = await view.findByRole("dialog", { name: /^Stop\s+pnpm dev\s*\?$/ });
  expect(confirm.textContent).toContain("apps/web · 2 processes · :5173");
  expect(within(confirm).getByText(/the system reuses its ID/)).toBeTruthy();
  await act(async () => fireEvent.click(within(confirm).getByRole("button", { name: "Stop" })));
  expect(workspaceProcessStop).toHaveBeenCalledWith({
    runnerId: TEST_RUNNER_ID,
    workspaceId: "repo",
    checkoutPath: "/worktrees/task-1",
    processRefs: ["40:400", "41:410"],
    acknowledgedPidReuseRisk: true,
  });
});

test("reads the list again after a stop, also with readers of the cache open", async () => {
  const { openFlyout, view, workspaceProcessesList } = mount();
  const flyout = await openFlyout();
  const reads = workspaceProcessesList.mock.calls.length;
  fireEvent.click(within(flyout).getByRole("button", { name: STOP_COMMAND }));
  fireEvent.click(await view.findByRole("button", { name: "Stop" }));
  await waitFor(() => expect(workspaceProcessesList.mock.calls.length).toBeGreaterThan(reads));
});

test("marks a command out of date when the host cannot verify it", async () => {
  let reads = 0;
  const { view, openFlyout } = mount({
    stop: async () => ({
      kind: "out_of_date",
      issue: {
        message: "This process now runs in another checkout.",
        nextAction: "Refresh the list.",
      },
    }),
    // The refresh after the outcome never ends, so the command stays out of date.
    list: () => (reads++ === 0 ? Promise.resolve(processes()) : new Promise(() => {})),
  });
  const flyout = await openFlyout();
  fireEvent.click(within(flyout).getByRole("button", { name: STOP_COMMAND }));
  fireEvent.click(await view.findByRole("button", { name: "Stop" }));
  expect(
    await view.findByText("This process now runs in another checkout. (2 processes)"),
  ).toBeTruthy();
  expect(await within(flyout).findByText("Out of date")).toBeTruthy();
  expect(within(flyout).getByRole("button", { name: STOP_COMMAND }).hasAttribute("disabled")).toBe(
    true,
  );
});

test("shows a partial read instead of the empty state", async () => {
  const { view, workspaceProcessesList } = mount({
    list: async () => ({
      groups: [],
      issues: [{ message: "OpenDucktor cannot read /work/task-a.", nextAction: "Fix access." }],
    }),
  });
  await waitFor(() => expect(workspaceProcessesList).toHaveBeenCalled());
  await act(async () => {});
  fireEvent.click(view.getByRole("button", { name: "Processes" }));
  const flyout = await view.findByRole("dialog", { name: "Processes" });
  fireEvent.click(
    await within(flyout).findByRole("button", { name: "Some processes may be missing" }),
  );
  expect(await view.findByText("OpenDucktor cannot read /work/task-a.")).toBeTruthy();
  expect(within(flyout).getByText("No processes found")).toBeTruthy();
});

test("shows why a command cannot stop", async () => {
  const reason = "OpenDucktor cannot tell this process apart from the runtime.";
  const { openFlyout } = mount({
    list: withRows((list) => {
      for (const row of list.groups[0]?.processes ?? [])
        row.stop = { allowed: false, issue: { message: reason, nextAction: "Stop the session." } };
    }),
  });
  const flyout = await openFlyout();
  const stop = within(flyout).getByRole("button", { name: STOP_COMMAND });
  expect(stop.hasAttribute("disabled")).toBe(true);
  expect(stop.getAttribute("title")).toBe(reason);
});

test("folds the processes that another app started behind one line", async () => {
  const { openFlyout } = mount({
    list: withRows((list) => {
      list.groups[0]?.processes.push({
        processRef: "50:500",
        pid: 50,
        name: "node",
        command: "node json-language-server --stdio",
        launcher: "Zed",
        stop: { allowed: true, requiresPidReuseAcknowledgment: false, forced: false },
        listeners: [],
      });
    }),
  });
  const flyout = await openFlyout();
  const zed = within(flyout).getByRole("button", { name: "Zed · 1 process" });
  expect(within(flyout).queryByTitle("node json-language-server --stdio")).toBeNull();
  fireEvent.click(zed);
  expect(await within(flyout).findByTitle("node json-language-server --stdio")).toBeTruthy();
  expect(within(flyout).getByText("2 commands · 1 port")).toBeTruthy();
});

test("says when the system ends the process at once", async () => {
  const { view, openFlyout } = mount({
    list: withRows((list) => {
      for (const row of list.groups[0]?.processes ?? [])
        row.stop = { allowed: true, requiresPidReuseAcknowledgment: false, forced: true };
    }),
  });
  const flyout = await openFlyout();
  fireEvent.click(within(flyout).getByRole("button", { name: STOP_COMMAND }));
  const confirm = await view.findByRole("dialog", { name: /^Stop\s+pnpm dev\s*\?$/ });
  expect(within(confirm).getByText(/The system ends each process at once/)).toBeTruthy();
  expect(within(confirm).queryByText(/the system reuses its ID/)).toBeNull();
});

test("filters with the keyboard: Enter opens a port, ArrowDown moves into the list", async () => {
  const { openFlyout, openExternalUrl } = mount();
  const flyout = await openFlyout();
  const filter = within(flyout).getByLabelText("Filter processes");
  await waitFor(() => expect(document.activeElement === filter).toBe(true));
  fireEvent.change(filter, { target: { value: "vite" } });
  fireEvent.keyDown(filter, { key: "Enter" });
  await waitFor(() =>
    expect(openExternalUrl).toHaveBeenCalledWith(TEST_RUNNER_ID, "http://127.0.0.1:5173/"),
  );
  fireEvent.keyDown(filter, { key: "ArrowDown" });
  const command = within(flyout).getByRole("button", { name: COMMAND });
  expect(document.activeElement).toBe(command);
  fireEvent.keyDown(command, { key: "ArrowLeft" });
  fireEvent.keyDown(command, { key: "ArrowUp" });
  expect(document.activeElement).toBe(filter);
});

test("shows filter results at once, without motion", async () => {
  const { openFlyout } = mount();
  const flyout = await openFlyout();
  const filter = within(flyout).getByLabelText("Filter processes");
  fireEvent.change(filter, { target: { value: "docker" } });
  // The checkout without a match leaves at once, with no exit motion to wait for.
  expect(within(flyout).queryByRole("region", { name: "Add login", hidden: true })).toBeNull();
  expect(within(flyout).getByRole("region", { name: "Other" })).toBeTruthy();
  fireEvent.change(filter, { target: { value: "" } });
  const back = await within(flyout).findByRole("region", { name: "Add login" });
  expect(back.getAttribute("data-animate-entry")).toBe("false");
});

test("clears the filter with the first Escape and closes the flyout with the next", async () => {
  const { view, openFlyout } = mount();
  const flyout = await openFlyout();
  const filter = within(flyout).getByLabelText("Filter processes");
  fireEvent.change(filter, { target: { value: "postgres" } });
  expect(await within(flyout).findByText("No command matches “postgres”")).toBeTruthy();
  fireEvent.keyDown(filter, { key: "Escape" });
  await waitFor(() => expect(filter.getAttribute("value") ?? "").toBe(""));
  expect(view.getByRole("dialog", { name: "Processes" })).toBeTruthy();
  fireEvent.keyDown(filter, { key: "Escape" });
  await waitFor(() => expect(view.queryByRole("dialog", { name: "Processes" })).toBeNull());
});

test("shows the resources of the machine above an empty list, and a filter keeps them", async () => {
  const { view } = mount({
    runners: async () => withRunnerResources(),
    list: async () => ({ groups: [], issues: [] }),
  });
  fireEvent.click(await view.findByRole("button", { name: "Processes" }));
  const flyout = await view.findByRole("dialog", { name: "Processes" });
  const resources = await within(flyout).findByRole("list", { name: "Resources of This computer" });
  await waitFor(() => expect(resources.textContent).toBe("CPU62%Memory21 / 32 GBDisk452 / 500 GB"));
  expect(await within(flyout).findByText("No running processes")).toBeTruthy();
  fireEvent.change(within(flyout).getByRole("textbox", { name: "Filter processes" }), {
    target: { value: "nothing" },
  });
  expect(within(flyout).getByRole("list", { name: "Resources of This computer" })).toBeTruthy();
});

test("reads the resources at once when the view opens", async () => {
  const { openFlyout, runnerResourcesRead, view } = mount({
    runners: async () => withRunnerResources(),
  });
  await view.findByRole("button", { name: "Processes, 2 commands running" });
  await waitFor(() => expect(runnerResourcesRead).toHaveBeenCalledTimes(1));
  await openFlyout();
  // The next timed read comes 2 seconds after this one.
  await waitFor(() => expect(runnerResourcesRead).toHaveBeenCalledTimes(2));
});

test("reads the resources when the pointer reaches the rail button, before the view opens", async () => {
  const { runnerResourcesRead, view } = mount({ runners: async () => withRunnerResources() });
  const button = await view.findByRole("button", { name: "Processes, 2 commands running" });
  await waitFor(() => expect(runnerResourcesRead).toHaveBeenCalledTimes(1));
  fireEvent.pointerEnter(button);
  await waitFor(() => expect(runnerResourcesRead).toHaveBeenCalledTimes(2));
  expect(view.queryByRole("dialog")).toBeNull();
});

test("opens the line of a machine to show each resource and every disk", async () => {
  const { view, openFlyout } = mount({
    runners: async () => withRunnerResources(),
    resources: async () =>
      machineResourcesFixture({
        disks: [machineDiskFixture("C:", 90), machineDiskFixture("D:", 20)],
      }),
  });
  await view.findByRole("button", { name: "Processes, 2 commands running" });
  const flyout = await openFlyout();
  // The closed line shows the fullest disk only.
  expect(await within(flyout).findByText("480")).toBeTruthy();
  expect(within(flyout).queryByText("410")).toBeNull();
  const details = within(flyout).getByRole("button", {
    name: "Resource details of This computer",
  });
  fireEvent.click(details);
  expect(details.getAttribute("aria-expanded")).toBe("true");
  expect(within(flyout).getByText("410")).toBeTruthy();
  // The values move to their own lines, so none shows twice.
  expect(within(flyout).getAllByText("480")).toHaveLength(1);
});

test("marks the rail button until the user sees the problem in the view", async () => {
  const { list, checkouts, remote } = testTwoRunnerWorkspace();
  const { view } = mount({
    active: { ...workspace, checkouts },
    runners: async () => withRunnerResources(list),
    resources: async (runnerId) =>
      machineResourcesFixture({
        alerts: runnerId === remote.runnerId ? [] : [memoryAlertFixture()],
      }),
  });
  const marked = await view.findByRole("button", {
    name: "Processes, 4 commands running. This computer is low on memory.",
  });
  expect(marked.title).toContain("This computer is low on memory.");
  expect(view.getByTestId("processes-resource-alert")).toBeTruthy();

  fireEvent.click(marked);
  const flyout = await view.findByRole("dialog", { name: "Processes" });
  // The measure shows its alert, also to a screen reader.
  const resources = await within(flyout).findByRole("list", { name: "Resources of This computer" });
  expect(within(resources).getByText("This computer is low on memory.")).toBeTruthy();

  fireEvent.click(within(flyout).getByRole("button", { name: "Close processes" }));
  expect(await view.findByRole("button", { name: "Processes, 4 commands running" })).toBeTruthy();
  expect(view.queryByTestId("processes-resource-alert")).toBeNull();
});

test("tells to update a runner that does not give its resources", async () => {
  const { openFlyout } = mount();
  const flyout = await openFlyout();
  expect(within(flyout).getByText("Update OpenDucktor to see resources.")).toBeTruthy();
});

test("a notification opens the view and never closes it", async () => {
  const { view } = mount();
  await view.findByRole("button", { name: "Processes, 2 commands running" });
  const open = view.getByRole("button", { name: /Open from a notification/ });
  fireEvent.click(open);
  expect(await view.findByRole("dialog", { name: "Processes" })).toBeTruthy();
  fireEvent.click(open);
  expect(view.getByRole("dialog", { name: "Processes" })).toBeTruthy();
});

test("a notification gives the reason when no machine is covered", async () => {
  const list = testRunnersList();
  list.runners[0]!.status = "offline";
  const { view } = mount({ runners: async () => list });
  await view.findByTitle("Runner offline. Reconnect This computer to continue.");
  fireEvent.click(view.getByRole("button", { name: /Open from a notification/ }));
  expect(view.getByText(/Runner offline\. Reconnect This computer/)).toBeTruthy();
  expect(view.queryByRole("dialog")).toBeNull();
});
