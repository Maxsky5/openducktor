import "../../test-support/dom-environment";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { expect, test } from "bun:test";
import type { RunnerSummary } from "@openducktor/contracts";
import { createMemoryClientStorage } from "../../platform/client-storage";
import { runnerQueryKeys } from "../../queries/runner-keys";
import { taskQueryKeys } from "../../queries/tasks";
import { createTaskCardFixture } from "../../test-support/shared-test-fixtures";
import { rememberManualLaunch } from "../../queries/runners";
import { effectiveRepoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID, testTwoRunnerWorkspace } from "../../test-support/runner-fixture";
import { createRuntimeHookHarness } from "../../test-support/runtime-hook-harness";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { useCheckoutToReview } from "../../workspaces/use-workspace-checkout";
import type { SessionStartModalIntent } from "./session-start-modal-types";
import { useSessionStartTarget } from "./use-session-start-target";

const specRequest = {
  source: "task_action",
  taskWorkflow: specPlanBuildWorkflow,
  taskId: "task",
  role: "spec",
  launchActionId: "spec_initial",
  title: "Start Spec session",
  postStartAction: "kickoff",
} as const;

const setup = (remoteSettings?: Promise<void>) => {
  const { list, remote, checkouts } = testTwoRunnerWorkspace();
  const storage = createMemoryClientStorage();
  const reads: string[] = [];
  const connection = createTestClientConnection({
    storage,
    client: {
      workspaceGetRepoConfig: async (workspaceId, id) => {
        if (!id) throw new Error("Missing runner");
        reads.push(id);
        const local = id === TEST_RUNNER_ID;
        if (!local) await remoteSettings;
        return effectiveRepoConfigFixture({
          workspaceId,
          branchPrefix: local ? "local" : "studio",
        });
      },
    },
  });
  const workspace = { workspaceId: "repo", checkouts };
  const harness = createRuntimeHookHarness<
    SessionStartModalIntent | null,
    ReturnType<typeof useSessionStartTarget> & {
      review: ReturnType<typeof useCheckoutToReview>["scope"];
    }
  >(
    (request) => ({
      ...useSessionStartTarget(workspace, request),
      review: useCheckoutToReview(workspace).scope,
    }),
    null,
    { connection },
  );
  let revision = 0;
  const publish = (local: RunnerSummary["status"], other: RunnerSummary["status"]) => {
    revision += 1;
    connection.queryClient.setQueryData(runnerQueryKeys.list, {
      ...list,
      revision,
      runners: [
        { ...list.runners[0]!, kind: "remote", status: local },
        { ...remote, status: other },
      ],
    });
  };
  const choice = () => harness.getLatest().runnerChoice;
  const dispose = async () => {
    await harness.unmount();
    await connection.dispose();
  };
  return {
    harness,
    connection,
    checkouts,
    storage,
    list,
    remote,
    publish,
    choice,
    dispose,
    reads,
  };
};

test("a displayed default stays selected through an outage without a saved preference", async () => {
  const h = setup();
  h.publish("online", "online");
  try {
    await h.harness.mount();
    for (const status of ["offline", "recovering", "online"] as const) {
      await h.harness.run(() => h.publish(status, "online"));
      await h.harness.waitFor(({ runnerChoice }) => runnerChoice.runner?.status === status);
      expect(h.choice().runnerId).toBe(TEST_RUNNER_ID);
      expect(h.choice().ready).toBe(status === "online");
    }
    expect(h.storage.getItem(JSON.stringify(["lastRunner", h.list.serverId, "repo"]))).toBeNull();
  } finally {
    await h.dispose();
  }
});

test("a runner pick stays in its dialog until a launch completes", async () => {
  const h = setup();
  h.publish("online", "online");
  const workspaceChoice = () =>
    h.connection.runnerSelection.chosen(h.list, { workspaceId: "repo", checkouts: h.checkouts });
  try {
    await h.harness.mount();
    await h.harness.update({ ...specRequest, requestId: "first" });
    await h.harness.run(() => h.choice().select(h.remote.runnerId));
    await h.harness.waitFor(({ runnerChoice }) => runnerChoice.ready);
    expect(h.choice().runnerId).toBe(h.remote.runnerId);
    expect(workspaceChoice()).toBe(TEST_RUNNER_ID);

    // Cancel, and a start that replaces the open dialog, both drop the pick.
    await h.harness.update(null);
    expect(h.choice().runnerId).toBe(TEST_RUNNER_ID);
    await h.harness.update({ ...specRequest, requestId: "second" });
    expect(h.choice().runnerId).toBe(TEST_RUNNER_ID);
    await h.harness.run(() => h.choice().select(h.remote.runnerId));
    await h.harness.update({ ...specRequest, requestId: "third" });
    expect(h.choice().runnerId).toBe(TEST_RUNNER_ID);

    await h.harness.run(() =>
      rememberManualLaunch(h.connection.queryClient, {
        workspaceId: "repo",
        runnerId: h.remote.runnerId,
      }),
    );
    await h.harness.update(null);
    expect(h.choice().runnerId).toBe(h.remote.runnerId);
  } finally {
    await h.dispose();
  }
});

test("the trust question covers the checkout of the open launch dialog", async () => {
  // The question comes while the settings of the checkout still load.
  const h = setup(new Promise(() => {}));
  h.publish("online", "online");
  const review = () => h.harness.getLatest().review?.runnerId;
  try {
    await h.harness.mount();
    expect(review()).toBe(TEST_RUNNER_ID);
    await h.harness.update({ ...specRequest, requestId: "first" });
    expect(review()).toBe(TEST_RUNNER_ID);
    await h.harness.run(() => h.choice().select(h.remote.runnerId));
    expect(h.harness.getLatest().review).toMatchObject({
      runnerId: h.remote.runnerId,
      repoPath: "/studio/repo",
    });

    // Cancel gives the question back to the checkout of the workspace.
    await h.harness.update(null);
    expect(review()).toBe(TEST_RUNNER_ID);

    // The work of a task launches on its own runner.
    const placement = { runnerId: h.remote.runnerId };
    await h.harness.update({ ...specRequest, requestId: "second", placement });
    expect(review()).toBe(h.remote.runnerId);
  } finally {
    await h.dispose();
  }
});

test("a first read of the checkout is pending, not an error", async () => {
  const settings = Promise.withResolvers<void>();
  const h = setup(settings.promise);
  h.publish("offline", "online");
  try {
    await h.harness.mount();
    await h.harness.update(specRequest);
    expect(h.harness.getLatest()).toMatchObject({ checkoutPending: true, checkoutError: null });
    await h.harness.run(() => settings.resolve());
    await h.harness.waitFor(({ checkoutPending }) => !checkoutPending);
    expect(h.harness.getLatest().repoSettings?.branchPrefix).toBe("studio");
  } finally {
    await h.dispose();
  }
});

test("the first choice prefers an online runner over an offline runner", async () => {
  const h = setup();
  h.publish("offline", "online");
  try {
    await h.harness.mount();
    expect(h.choice().runnerId).toBe(h.remote.runnerId);
    await h.harness.run(() => h.publish("online", "online"));
    await h.harness.waitFor(({ runnerChoice }) => runnerChoice.list?.revision === 2);
    expect(h.choice().runnerId).toBe(h.remote.runnerId);
  } finally {
    await h.dispose();
  }
});

test("an early runner change blocks launch until its settings arrive and never replaces a newer choice", async () => {
  const settings = Promise.withResolvers<void>();
  const h = setup(settings.promise);
  h.publish("online", "online");
  try {
    await h.harness.mount();
    expect(h.reads).toEqual([]);
    await h.harness.update(specRequest);
    await h.harness.waitFor((state) => state.repoSettings?.branchPrefix === "local");
    expect(h.reads).toContain(h.remote.runnerId);
    await h.harness.run(() => h.choice().select(h.remote.runnerId));
    expect(h.choice().ready).toBe(false);
    expect(h.harness.getLatest().repoSettings?.branchPrefix).toBe("local");
    expect(h.harness.getLatest().checkoutError).toBeNull();
    await h.harness.run(() => h.choice().select(TEST_RUNNER_ID));
    expect(h.choice().ready).toBe(true);
    await h.harness.run(() => settings.resolve());
    expect(h.choice().runnerId).toBe(TEST_RUNNER_ID);

    await h.harness.run(() => h.choice().select(h.remote.runnerId));
    await h.harness.waitFor(({ runnerChoice }) => runnerChoice.ready);
    expect(h.choice().runnerId).toBe(h.remote.runnerId);
    expect(h.harness.getLatest().repoSettings?.branchPrefix).toBe("studio");
    expect(h.reads).toHaveLength(2);
  } finally {
    await h.dispose();
  }
});

test.each(["prepared", "absent"])(
  "an open dialog follows a start through recovery to %s",
  async (state) => {
    const h = setup();
    h.publish("online", "online");
    const placement = { runnerId: null, pendingRunnerId: h.remote.runnerId };
    const task = createTaskCardFixture({ id: specRequest.taskId, ...placement });
    const publish = (card: typeof task) =>
      h.connection.queryClient.setQueryData(taskQueryKeys.repoData({ workspaceId: "repo" }), {
        tasks: [card],
      });
    try {
      publish(task);
      await h.harness.mount();
      await h.harness.update({ ...specRequest, placement });
      expect(h.choice().reason).toContain("starting");
      await h.harness.run(() => publish({ ...task, startUnconfirmed: true }));
      await h.harness.waitFor(
        ({ runnerChoice }) => runnerChoice.reason?.includes("unconfirmed") === true,
      );
      expect(h.choice().ready).toBe(false);
      expect(h.reads).toEqual([]);
      const assigned = state === "prepared";
      await h.harness.run(() =>
        publish({ ...task, pendingRunnerId: null, runnerId: assigned ? h.remote.runnerId : null }),
      );
      await h.harness.waitFor(
        ({ repoSettings }) => repoSettings?.branchPrefix === (assigned ? "studio" : "local"),
      );
      expect(h.choice()).toMatchObject({
        ready: true,
        locked: assigned,
        runnerId: assigned ? h.remote.runnerId : TEST_RUNNER_ID,
      });
    } finally {
      await h.dispose();
    }
  },
);

test("a pinned task reads only its own runner and surfaces its checkout failure", async () => {
  const settings = Promise.withResolvers<void>();
  const h = setup(settings.promise);
  h.publish("online", "online");
  try {
    await h.harness.mount();
    await h.harness.update({ ...specRequest, placement: { runnerId: h.remote.runnerId } });
    await h.harness.run(() => settings.reject(new Error("Cannot read the repository.")));
    await h.harness.waitFor(({ checkoutError }) => checkoutError === "Cannot read the repository.");
    expect(h.reads).toEqual([h.remote.runnerId]);
    expect(h.harness.getLatest().repoSettings).toBeNull();
  } finally {
    await h.dispose();
  }
});
