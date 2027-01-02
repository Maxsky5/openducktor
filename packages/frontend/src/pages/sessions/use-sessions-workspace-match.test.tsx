import { expect, mock, test } from "bun:test";
import { testWorkspaceRecordCheckouts } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { WorkspaceRecord } from "@openducktor/contracts";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type ReactElement, startTransition, useRef, useState } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { WorkspaceStateContext } from "@/state/app-state-contexts";
import {
  createWorkspaceRecordFixture,
  createWorkspaceStateFixture,
} from "@/test-utils/shared-test-fixtures";
import { QueryProvider } from "@/test-utils/query-provider";
import { UNUSED_NO_PROJECT_WORKSPACE } from "@openducktor/frontend-core/workspaces/workspace-functions";
import type { SessionView } from "./session-view-resolution";
import { useSessionsWorkspaceMatch } from "./use-sessions-workspace-match";

const alpha = createWorkspaceRecordFixture({ workspaceId: "alpha", workspaceName: "Alpha" });
const beta = createWorkspaceRecordFixture({
  workspaceId: "beta",
  workspaceName: "Beta",
  checkouts: testWorkspaceRecordCheckouts("/beta"),
  isActive: false,
});
const gamma = createWorkspaceRecordFixture({
  workspaceId: "gamma",
  workspaceName: "Gamma",
  checkouts: testWorkspaceRecordCheckouts("/gamma"),
  isActive: false,
});
const recordsById = new Map(
  [alpha, beta, gamma, UNUSED_NO_PROJECT_WORKSPACE].map((record) => [record.workspaceId, record]),
);
const closed = createWorkspaceRecordFixture({
  workspaceId: "closed",
  workspaceName: "Closed",
  checkouts: testWorkspaceRecordCheckouts("/closed"),
  isActive: false,
});

function Probe({
  keptViews,
  isActive,
}: {
  keptViews: readonly SessionView[];
  isActive: boolean;
}): ReactElement {
  const location = useLocation();
  const workspaceMatch = useSessionsWorkspaceMatch(keptViews, isActive);
  return (
    <>
      <output aria-label="Address">{`${location.pathname}${location.search}`}</output>
      <output aria-label="Address state">{JSON.stringify(location.state)}</output>
      <output aria-label="State">
        {workspaceMatch.kind === "failed"
          ? `failed: ${workspaceMatch.message}`
          : workspaceMatch.kind}
      </output>
      {workspaceMatch.kind === "failed" && workspaceMatch.retry ? (
        <button type="button" onClick={workspaceMatch.retry}>
          Retry
        </button>
      ) : null}
    </>
  );
}

const renderWorkspaceMatch = ({
  initialEntry,
  selectWorkspace = async () => true,
  keptViews = [],
  workspaces = [alpha, beta, gamma],
}: {
  initialEntry: string;
  /** The open workspaces. The first one is active. */
  workspaces?: readonly WorkspaceRecord[];
  keptViews?: readonly SessionView[];
  /** Resolves false when another workspace action replaced the switch before it applied. */
  selectWorkspace?: (workspaceId: string) => Promise<boolean>;
}) => {
  function Harness(): ReactElement {
    const [active, setActive] = useState<WorkspaceRecord | null>(workspaces[0] ?? null);
    const [isActive, setIsActive] = useState(true);
    const navigate = useNavigate();
    // As in the app, a later selection replaces an earlier one that did not apply yet.
    const versionRef = useRef(0);
    const state = createWorkspaceStateFixture({
      workspaces: [...workspaces],
      closedWorkspaces: [closed],
      activeWorkspace: active,
      selectWorkspace: async (workspaceId, onSelected) => {
        const version = ++versionRef.current;
        if ((await selectWorkspace(workspaceId)) && versionRef.current === version) {
          startTransition(() => {
            setActive(recordsById.get(workspaceId) ?? alpha);
            onSelected?.();
          });
        }
      },
    });
    return (
      <WorkspaceStateContext.Provider value={state}>
        <button type="button" onClick={() => setActive(beta)}>
          Select Beta from the rail
        </button>
        <button type="button" onClick={() => setActive(gamma)}>
          Select Gamma from the rail
        </button>
        <button
          type="button"
          onClick={() => navigate("/sessions?workspace=beta&kind=workspace&session=chat-1")}
        >
          Open a Beta chat
        </button>
        <button type="button" onClick={() => navigate(-1)}>
          Back
        </button>
        <button type="button" onClick={() => navigate(1)}>
          Forward
        </button>
        <button type="button" onClick={() => setIsActive(false)}>
          Leave Sessions
        </button>
        <button type="button" onClick={() => setIsActive(true)}>
          Return to Sessions
        </button>
        <button type="button" onClick={() => setActive(UNUSED_NO_PROJECT_WORKSPACE)}>
          Select No project from the rail
        </button>
        <Probe keptViews={keptViews} isActive={isActive} />
      </WorkspaceStateContext.Provider>
    );
  }
  return render(
    <QueryProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Harness />
      </MemoryRouter>
    </QueryProvider>,
  );
};

const address = () => screen.getByLabelText("Address").textContent;
const state = () => screen.getByLabelText("State").textContent;

test("names the active workspace in an address that has none", async () => {
  renderWorkspaceMatch({ initialEntry: "/sessions?kind=task&task=t-1" });

  await waitFor(() => expect(address()).toBe("/sessions?kind=task&task=t-1&workspace=alpha"));
  expect(state()).toBe("ready");
});

test("opens the workspace that a new address names and keeps the requested target", async () => {
  const selectWorkspace = mock(async (_workspaceId: string) => true);
  renderWorkspaceMatch({
    initialEntry: "/sessions?workspace=beta&kind=workspace&session=chat-1",
    selectWorkspace,
  });

  await waitFor(() => expect(state()).toBe("ready"));
  expect(selectWorkspace).toHaveBeenCalledWith("beta");
  expect(address()).toBe("/sessions?workspace=beta&kind=workspace&session=chat-1");
});

test("follows a workspace change from elsewhere and drops the old selection", async () => {
  renderWorkspaceMatch({ initialEntry: "/sessions?workspace=alpha&kind=task&task=t-1" });
  await waitFor(() => expect(state()).toBe("ready"));

  fireEvent.click(screen.getByRole("button", { name: "Select Beta from the rail" }));

  await waitFor(() => expect(address()).toBe("/sessions?workspace=beta&kind=task"));
  expect(state()).toBe("ready");
});

test("returns to the kept address of the workspace that the rail selects", async () => {
  const sessionless = { sessionlessTask: { workspaceId: "beta", taskId: "t-2", role: "build" } };
  const keptView = (kind: SessionView["kind"], search: string): SessionView => ({
    id: `${kind}-view`,
    search,
    state: sessionless,
    kind,
    workspace: beta,
    scope: [],
  });
  renderWorkspaceMatch({
    initialEntry: "/sessions?workspace=alpha&kind=task&task=t-1",
    keptViews: [
      keptView("task", "?workspace=beta&kind=task&task=t-2&agent=build&attention=permission"),
      keptView("workspace", "?workspace=beta&kind=workspace&session=chat-1"),
    ],
  });
  await waitFor(() => expect(state()).toBe("ready"));

  fireEvent.click(screen.getByRole("button", { name: "Select Beta from the rail" }));

  await waitFor(() =>
    expect(address()).toBe("/sessions?workspace=beta&kind=task&task=t-2&agent=build"),
  );
  expect(screen.getByLabelText("Address state").textContent).toBe(JSON.stringify(sessionless));
  expect(state()).toBe("ready");
});

test("reports a closed workspace instead of opening another conversation", async () => {
  renderWorkspaceMatch({ initialEntry: "/sessions?workspace=closed&kind=task&task=t-1" });

  await waitFor(() =>
    expect(state()).toBe("failed: Closed is closed. Reopen it to see its sessions."),
  );
  expect(address()).toBe("/sessions?workspace=closed&kind=task&task=t-1");
});

test("reports a failed workspace switch and retries it on request", async () => {
  let attempts = 0;
  renderWorkspaceMatch({
    initialEntry: "/sessions?workspace=beta&kind=task&task=t-1",
    selectWorkspace: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("Workspace selection failed.");
      return true;
    },
  });

  await waitFor(() => expect(state()).toBe("failed: Workspace selection failed."));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  });

  await waitFor(() => expect(state()).toBe("ready"));
  expect(attempts).toBe(2);
  expect(address()).toBe("/sessions?workspace=beta&kind=task&task=t-1");
});

test("follows a rail selection made while the address waits for its workspace", async () => {
  let finishSwitch: (applied: boolean) => void = () => {};
  const selectWorkspace = mock(
    (_workspaceId: string) =>
      new Promise<boolean>((resolve) => {
        finishSwitch = resolve;
      }),
  );
  renderWorkspaceMatch({
    initialEntry: "/sessions?workspace=beta&kind=task&task=t-1",
    selectWorkspace,
  });
  await waitFor(() => expect(selectWorkspace).toHaveBeenCalledTimes(1));
  expect(state()).toBe("pending");

  fireEvent.click(screen.getByRole("button", { name: "Select Gamma from the rail" }));
  await act(async () => {
    finishSwitch(false);
  });

  await waitFor(() => expect(address()).toBe("/sessions?workspace=gamma&kind=task"));
  expect(state()).toBe("ready");
  expect(selectWorkspace).toHaveBeenCalledTimes(1);
});

test("offers a retry when another workspace action replaced the switch", async () => {
  let attempts = 0;
  renderWorkspaceMatch({
    initialEntry: "/sessions?workspace=beta&kind=task&task=t-1",
    selectWorkspace: async () => {
      attempts += 1;
      return attempts > 1;
    },
  });

  await waitFor(() =>
    expect(state()).toBe("failed: Another workspace action interrupted opening this workspace."),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  });

  await waitFor(() => expect(state()).toBe("ready"));
  expect(attempts).toBe(2);
  expect(address()).toBe("/sessions?workspace=beta&kind=task&task=t-1");
});

test("Back during a pending switch keeps the earlier workspace and its address", async () => {
  const finish = new Map<string, (applied: boolean) => void>();
  const selectWorkspace = mock(
    (workspaceId: string) =>
      new Promise<boolean>((resolve) => {
        finish.set(workspaceId, resolve);
      }),
  );
  renderWorkspaceMatch({
    initialEntry: "/sessions?workspace=alpha&kind=workspace&session=chat-0",
    selectWorkspace,
  });
  await waitFor(() => expect(state()).toBe("ready"));

  fireEvent.click(screen.getByRole("button", { name: "Open a Beta chat" }));
  await waitFor(() => expect(selectWorkspace).toHaveBeenCalledWith("beta"));
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(selectWorkspace).toHaveBeenLastCalledWith("alpha"));
  await act(async () => {
    finish.get("beta")?.(true);
    finish.get("alpha")?.(true);
  });

  expect(address()).toBe("/sessions?workspace=alpha&kind=workspace&session=chat-0");
  expect(state()).toBe("ready");

  // The cancelled address opens its workspace again.
  fireEvent.click(screen.getByRole("button", { name: "Forward" }));
  await waitFor(() => expect(selectWorkspace).toHaveBeenCalledTimes(3));
  expect(selectWorkspace).toHaveBeenLastCalledWith("beta");
  await act(async () => {
    finish.get("beta")?.(true);
  });
  await waitFor(() => expect(state()).toBe("ready"));
  expect(address()).toBe("/sessions?workspace=beta&kind=workspace&session=chat-1");
});

test("clears a prior failure when leaving Sessions so returning to the same location key reports pending", async () => {
  let attempts = 0;
  let finishSecondAttempt: (applied: boolean) => void = () => {};
  renderWorkspaceMatch({
    initialEntry: "/sessions?workspace=beta&kind=task&task=t-1",
    selectWorkspace: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("Host unavailable");
      return new Promise<boolean>((resolve) => {
        finishSecondAttempt = resolve;
      });
    },
  });

  await waitFor(() => expect(state()).toBe("failed: Host unavailable"));

  fireEvent.click(screen.getByRole("button", { name: "Leave Sessions" }));
  expect(state()).toBe("ready");

  fireEvent.click(screen.getByRole("button", { name: "Return to Sessions" }));
  await waitFor(() => expect(attempts).toBe(2));
  expect(state()).toBe("pending");

  await act(async () => {
    finishSecondAttempt(true);
  });
  await waitFor(() => expect(state()).toBe("ready"));
});

const NO_PROJECT_ID = UNUSED_NO_PROJECT_WORKSPACE.workspaceId;

test.each([{ workspaces: [alpha, beta] }, { workspaces: [] }])(
  "an address opens No project before its first use with $workspaces.length open workspaces",
  async ({ workspaces }) => {
    const initialEntry = `/sessions?workspace=${NO_PROJECT_ID}&kind=workspace&draft=draft-1`;
    renderWorkspaceMatch({ initialEntry, workspaces });
    await waitFor(() => expect(state()).toBe("ready"));
    expect(address()).toBe(initialEntry);
  },
);

test("a rail switch to No project leaves the task sessions", async () => {
  renderWorkspaceMatch({ initialEntry: "/sessions?workspace=alpha&kind=task&task=t-1" });
  fireEvent.click(screen.getByRole("button", { name: "Select No project from the rail" }));
  await waitFor(() =>
    expect(address()).toBe(`/sessions?workspace=${NO_PROJECT_ID}&kind=workspace`),
  );
});
