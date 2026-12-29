import { expect, mock, onTestFinished, test } from "bun:test";
import {
  checkoutBinding,
  type RunnersListResult,
  type RunnerSummary,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import {
  testRunnersList,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { effectiveRepoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createWorkspaceRecordFixture } from "@/test-utils/shared-test-fixtures";
import { LinkWorkspaceDialog } from "./link-workspace-dialog";

const remote = (displayName: string, overrides: Partial<RunnerSummary> = {}): RunnerSummary => ({
  ...testRunnersList().runners[0]!,
  kind: "remote",
  runnerId: crypto.randomUUID(),
  displayName,
  ...overrides,
});
const offline = { status: "offline", instanceId: null } as const;

const workspace = createWorkspaceRecordFixture({ workspaceId: "repo", workspaceName: "Atlas" });

function setup({
  runners,
  runner,
  config = effectiveRepoConfigFixture({ workspaceId: "repo" }),
  attach = async () => workspace,
  cancelClone = async () => false,
  record = workspace,
}: {
  runners: RunnerSummary[];
  runner?: RunnerSummary;
  config?: ReturnType<typeof effectiveRepoConfigFixture>;
  attach?: HostClient["workspaceCheckoutAttach"];
  cancelClone?: HostClient["gitCancelClone"];
  record?: WorkspaceRecord;
}) {
  const local = testRunnersList();
  let { revision } = local;
  const list: RunnersListResult = { ...local, runners: [...local.runners, ...runners] };
  const attachMock = mock(attach);
  const onClose = mock();
  const onConfigureGit = mock();
  const connection = createTestClientConnection({
    client: {
      workspaceGetRepoConfig: async () => config,
      workspaceCheckoutAttach: attachMock,
      gitCancelClone: cancelClone,
      workspaceCatalogGet: async () => ({
        catalogRevision: 0,
        openWorkspaces: [workspace],
        closedWorkspaces: [],
        incompleteRemovals: [],
      }),
      filesystemResolvePath: async () => null,
      filesystemListDirectory: async () => ({
        currentPath: "/home/dev/atlas",
        currentPathIsGitRepo: true,
        parentPath: "/home/dev",
        homePath: "/home/dev",
        entries: [],
      }),
    },
  });
  connection.queryClient.setQueryData(runnerQueryKeys.list, list);
  const ui = (shown: WorkspaceRecord) => (
    <QueryProvider connection={connection}>
      <LinkWorkspaceDialog
        open
        workspace={shown}
        {...(runner && { runner })}
        onClose={onClose}
        onConfigureGit={onConfigureGit}
      />
    </QueryProvider>
  );
  const view = render(ui(record));
  onTestFinished(async () => {
    view.unmount();
    await connection.dispose();
  });
  return {
    /** The runner that the views of the workspace use. */
    current: (linked: WorkspaceRecord) => connection.runnerSelection.chosen(list, linked),
    attach: attachMock,
    onClose,
    onConfigureGit,
    showWorkspace: (linked: WorkspaceRecord) => view.rerender(ui(linked)),
    updateRunners: (change: (row: RunnerSummary) => RunnerSummary) =>
      act(async () => {
        connection.queryClient.setQueryData<RunnersListResult>(runnerQueryKeys.list, {
          ...list,
          revision: ++revision,
          runners: list.runners.map(change),
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      }),
  };
}

const button = (name: string | RegExp) => screen.findByRole<HTMLButtonElement>("button", { name });
const nextTask = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const linkFolder = async () => {
  const action = await button("Link folder");
  await waitFor(() => expect(action.disabled).toBe(false));
  fireEvent.click(action);
};

test("offers the active runners without the workspace and keeps the first choice", async () => {
  const laptop = remote("Laptop", offline);
  const studio = remote("Studio");
  const { updateRunners } = setup({
    runners: [laptop, studio, remote("Retired", { status: "revoked", instanceId: null })],
  });
  screen.getByRole("dialog", { name: "Link another runner", description: "Atlas" });
  const picker = screen.getByRole("button", { name: "Runner" });
  expect(picker.textContent).toContain("Studio");
  fireEvent.click(picker);
  expect(
    (await screen.findAllByRole("option")).map((option) => option.getAttribute("aria-label")),
  ).toEqual(["Laptop Offline", "Studio Online"]);
  fireEvent.click(picker);

  await updateRunners((row) => {
    if (row.runnerId === studio.runnerId) return { ...row, ...offline };
    return row.runnerId === laptop.runnerId
      ? { ...row, status: "online", instanceId: "laptop" }
      : row;
  });
  expect(picker.textContent).toContain("Studio");
  expect(screen.getByRole("alert").textContent).toContain("Reconnect Studio");
  expect((await button("Link folder")).disabled).toBe(true);
});

test("stays open and on its runner until the folder link finishes", async () => {
  const laptop = remote("Laptop");
  const computer = testRunnersList().runners[0]!;
  const checkout = (runnerId: string) =>
    checkoutBinding({ ...testWorkspaceRecordCheckout(), runnerId });
  const record = { ...workspace, checkouts: [checkout(laptop.runnerId)] };
  const linked = { ...record, checkouts: [...record.checkouts, checkout(computer.runnerId)] };
  const pending = Promise.withResolvers<WorkspaceRecord>();
  const { attach, current, onClose, showWorkspace } = setup({
    runners: [laptop, remote("Studio")],
    runner: computer,
    record,
    attach: () => pending.promise,
  });
  expect(screen.queryByRole("button", { name: "Runner" })).toBeNull();
  await linkFolder();
  await waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
  expect(attach).toHaveBeenCalledWith({
    workspaceId: "repo",
    runnerId: computer.runnerId,
    source: { kind: "folder", repoPath: "/home/dev/atlas" },
  });
  const close = await button("Close");
  await waitFor(() => expect(close.disabled).toBe(true));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  // Radix hears an outside press from the next task on, and reports it in a later task.
  await nextTask();
  fireEvent.pointerDown(document.body, { button: 0, pointerType: "mouse" });
  fireEvent.click(document.body);
  await nextTask();
  expect(onClose).not.toHaveBeenCalled();

  showWorkspace(linked);
  expect(screen.queryByText(/already has this workspace/)).toBeNull();
  await act(async () => pending.resolve(linked));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  // The new link does not replace the runner that the user works on.
  expect(current(linked)).toBe(laptop.runnerId);
});

test("shows a failed link and lets the user close or retry", async () => {
  const studio = remote("Studio");
  const { attach, onClose } = setup({
    runners: [studio],
    attach: async () => {
      throw new Error("This folder has another origin.");
    },
  });
  await linkFolder();
  await screen.findByText("This folder has another origin.");
  expect(onClose).not.toHaveBeenCalled();
  await linkFolder();
  await waitFor(() => expect(attach).toHaveBeenCalledTimes(2));
  const close = await button("Close");
  await waitFor(() => expect(close.disabled).toBe(false));
  fireEvent.click(close);
  expect(onClose).toHaveBeenCalledTimes(1);
});

const githubConfig = effectiveRepoConfigFixture({
  workspaceId: "repo",
  git: {
    provider: {
      id: "github",
      enabled: true,
      repository: { host: "github.com", owner: "acme", name: "atlas" },
    },
  },
});

test("clones the configured repository on the chosen runner over HTTPS or SSH", async () => {
  const studio = remote("Studio");
  const { attach, onClose } = setup({ runners: [studio], config: githubConfig });
  fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
  await screen.findByText("https://github.com/acme/atlas.git");
  fireEvent.change(await screen.findByLabelText("New destination folder"), {
    target: { value: "/work/atlas" },
  });
  fireEvent.click(await button("Clone"));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  const clone = { workspaceId: "repo", runnerId: studio.runnerId };
  const source = { kind: "clone", destination: "/work/atlas" };
  expect(attach).toHaveBeenLastCalledWith({ ...clone, source: { ...source, protocol: "https" } });

  fireEvent.click(await screen.findByRole("radio", { name: "SSH" }));
  await screen.findByText("git@github.com:acme/atlas.git");
  fireEvent.click(await button("Clone"));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  expect(attach).toHaveBeenLastCalledWith({ ...clone, source: { ...source, protocol: "ssh" } });
  await nextTask();
});

test("cancels a running clone on its runner and keeps the form", async () => {
  const studio = remote("Studio");
  const reply = Promise.withResolvers<WorkspaceRecord>();
  const cancelClone = mock<HostClient["gitCancelClone"]>(async () => {
    reply.reject(new Error("The clone was cancelled."));
    return true;
  });
  const { attach, onClose } = setup({
    runners: [studio],
    config: githubConfig,
    attach: () => reply.promise,
    cancelClone,
  });
  fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
  fireEvent.change(await screen.findByLabelText("New destination folder"), {
    target: { value: "/work/atlas" },
  });
  const footer = () => Array.from(clone.parentElement!.children, ({ textContent }) => textContent);
  const clone = await button("Clone");
  expect(footer()).toEqual([" Close", "Clone"]);
  fireEvent.click(clone);
  // Cancel takes the place of Close, and the clone button keeps its label, so nothing moves.
  const cancel = await button("Cancel clone");
  expect(footer()).toEqual([" Cancel clone", "Clone"]);
  expect(clone.getAttribute("aria-busy")).toBe("true");
  fireEvent.click(cancel);
  await waitFor(() => expect(cancelClone).toHaveBeenCalledWith(studio.runnerId, "/work/atlas"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel clone" })).toBeNull());
  await nextTask();
  expect(screen.queryByText("The clone was cancelled.")).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>("New destination folder").value).toBe(
    "/work/atlas",
  );
  expect((await button("Clone")).disabled).toBe(false);
  expect(attach).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});

test("shows why a cancel failed and lets the clone go on", async () => {
  const reply = Promise.withResolvers<WorkspaceRecord>();
  const { onClose } = setup({
    runners: [remote("Studio")],
    config: githubConfig,
    attach: () => reply.promise,
    cancelClone: async () => {
      throw new Error("The runner did not answer.");
    },
  });
  fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
  fireEvent.change(await screen.findByLabelText("New destination folder"), {
    target: { value: "/work/atlas" },
  });
  fireEvent.click(await button("Clone"));
  fireEvent.click(await button("Cancel clone"));
  await screen.findByText("Could not cancel the clone: The runner did not answer.");
  await act(async () => reply.resolve(workspace));
  await nextTask();
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("opens the Git settings when the workspace has no repository to clone", async () => {
  const { onClose, onConfigureGit } = setup({ runners: [remote("Studio")] });
  fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
  fireEvent.click(await button("Set up Git provider"));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onConfigureGit).toHaveBeenCalledWith("repo");
});
