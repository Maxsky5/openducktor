import { RELAYED_RUNNER_COMMANDS } from "@openducktor/contracts";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BrowserTabOwner, HostCommandArgs, HostEventEnvelope } from "@openducktor/contracts";
import type { OwnerReadInput } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { createRemoteBrowserTabs } from "../../../adapters/runner-link/server-side/remote-browser";
import { BrowserServiceError } from "../../../application/browser/browser-service-error";
import { hostErrorResponse } from "../../../interface/router/host-invoke-failure";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import { createEffectHostCommandRouter } from "../../../interface/router/host-command-router";
import { createRunnerBrowserTestDouble } from "../../../test-support/runner-machine-test-ports";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { createRunnerCommandRelay } from "../../../interface/runner-link/server/runner-command-relay";

const links: RunnerCoreLink[] = [];
let root = "";

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "odt-browser-runner-")));
});

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

type ServerRequests = NonNullable<Parameters<typeof openRunnerCoreLink>[2]>;

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const taskOwner: BrowserTabOwner = { kind: "task", workspaceId: "repo", taskId: "task-1" };
const tabId = (index: number) => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

/** The server end of a runner core with a page-less browser engine and its own config root. */
const openBrowserRunner = async (serverRequests: ServerRequests = {}) => {
  const configRoot = await mkdtemp(path.join(root, "config-"));
  const repoPath = path.join(configRoot, "repo");
  await mkdir(repoPath);
  const ownerReads: OwnerReadInput[] = [];
  const events: HostEventEnvelope[] = [];
  const link = await openRunnerCoreLink(
    {
      browser: createRunnerBrowserTestDouble({ configRoot }),
      paths: createMachinePathsTestDouble({
        defaultWorktreeBasePath: () => path.join(configRoot, "worktrees"),
        resolveConfiguredPath: (value: string) => value,
      }),
    },
    undefined,
    {
      "owner.read": (input) =>
        Effect.sync(() => {
          ownerReads.push(input);
          return { owner: null };
        }),
      "settings.repoConfigRead": ({ workspaceId }) =>
        Effect.succeed(
          repoConfigFixture({
            workspaceId,
            checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
          }),
        ),
      ...serverRequests,
    },
    { onHostEvent: (envelope) => events.push(envelope) },
  );
  links.push(link);
  const server = createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers: createRunnerCommandRelay(link, RELAYED_RUNNER_COMMANDS),
  });
  const args = (input: Exclude<HostCommandArgs, undefined>) => ({
    runnerId: TEST_RUNNER_ID,
    ...input,
  });
  return {
    ownerReads,
    events,
    browser: createRemoteBrowserTabs(link.runner),
    invoke: (command: string, input: Exclude<HostCommandArgs, undefined> = {}) =>
      run(server.dispatch(command, args(input))),
    /** The error response that the client gets for a failed command. */
    failure: async (command: string, input: Exclude<HostCommandArgs, undefined>) => {
      const failure = await run(Effect.flip(server.dispatch(command, args(input))));
      // The server keeps the runner failure, so the client gets the response of the runner.
      expect(failure).toMatchObject({
        _tag: "HostOperationError",
        cause: { _tag: "RunnerOperationError" },
      });
      return hostErrorResponse(failure);
    },
  };
};

const openTab = (
  runner: Awaited<ReturnType<typeof openBrowserRunner>>,
  index: number,
  owner: BrowserTabOwner = taskOwner,
) => runner.invoke("browser_tab_open", { owner, tabId: tabId(index), address: "localhost:5173" });

describe("browser runner services", () => {
  test("relays the browser commands, checks the tab owner on the server, and forwards events", async () => {
    const runner = await openBrowserRunner();

    expect(await openTab(runner, 1)).toMatchObject({
      tabId: tabId(1),
      owner: taskOwner,
      url: "http://localhost:5173/",
    });
    expect(await runner.invoke("browser_tabs_list")).toMatchObject({
      tabs: [{ tabId: tabId(1) }],
    });
    expect(runner.ownerReads).toEqual([
      { subject: "tab_owner", owner: taskOwner, operation: "browser.tab.open" },
    ]);
    expect(runner.events).toContainEqual(
      expect.objectContaining({
        channel: "openducktor://browser-event",
        payload: expect.objectContaining({ type: "tab_upserted" }),
      }),
    );
    expect(await runner.failure("browser_tab_close", { tabId: tabId(9) })).toMatchObject({
      failure: { kind: "browser", browserFailure: { code: "browser_tab_not_found" } },
    });
  });

  test("refuses a tab owner that the server refuses", async () => {
    const runner = await openBrowserRunner({
      "owner.read": (input) =>
        Effect.fail(
          new BrowserServiceError({
            code: "browser_owner_unavailable",
            operation: input.subject === "tab_owner" ? input.operation : "caller",
            message: "This Workspace Session is archived. Restore it before you open browser tabs.",
          }),
        ),
    });

    expect(
      await runner.failure("browser_tab_open", {
        owner: taskOwner,
        tabId: tabId(1),
        address: null,
      }),
    ).toMatchObject({
      failure: {
        kind: "browser",
        browserFailure: {
          code: "browser_owner_unavailable",
          message: "This Workspace Session is archived. Restore it before you open browser tabs.",
        },
      },
    });
    expect(await runner.invoke("browser_tabs_list")).toEqual({ tabs: [] });
  });

  test("closes the tabs of an owner and reports each closed tab to the server caller", async () => {
    const runner = await openBrowserRunner();
    const otherOwner: BrowserTabOwner = { kind: "task", workspaceId: "repo", taskId: "task-2" };
    await openTab(runner, 1);
    await openTab(runner, 2);
    await openTab(runner, 3, otherOwner);

    let closedCount = 0;
    const onClosed = () => {
      closedCount += 1;
    };
    expect(await run(runner.browser.closeOwnerTabs(taskOwner, onClosed))).toBe(true);
    expect(closedCount).toBe(2);
    expect(await run(runner.browser.closeOwnerTabs(taskOwner, onClosed))).toBe(false);
    expect(closedCount).toBe(2);
    expect(await runner.invoke("browser_tabs_list")).toMatchObject({
      tabs: [{ tabId: tabId(3) }],
    });

    await run(runner.browser.removeWorkspace("repo"));
    expect(await runner.invoke("browser_tabs_list")).toEqual({ tabs: [] });
  });
});
