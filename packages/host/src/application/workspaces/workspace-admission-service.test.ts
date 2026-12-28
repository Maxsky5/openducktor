import { describe, expect, test } from "bun:test";
import type { WorkspaceCatalog, WorkspaceRecord } from "@openducktor/contracts";
import { Deferred, Effect, Fiber } from "effect";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createWorkspaceSettingsServiceTestDouble } from "../../test-support/service-test-doubles";
import { createWorkspaceAdmissionService } from "./workspace-admission-service";

const workspaceRecord = (
  workspaceId: string,
  repoPath: string,
  isActive = false,
): WorkspaceRecord => ({
  workspaceId,
  workspaceName: workspaceId,
  abbreviation: null,
  tileColor: null,
  isActive,
  checkouts: [
    {
      runnerId: TEST_RUNNER_ID,
      checkout: {
        repoPath,
        hasConfig: true,
        configuredWorktreeBasePath: null,
        defaultWorktreeBasePath: `/managed/${workspaceId}`,
        effectiveWorktreeBasePath: `/managed/${workspaceId}`,
      },
    },
  ],
});

const catalog = (overrides: Partial<WorkspaceCatalog> = {}): WorkspaceCatalog => ({
  catalogRevision: 0,
  openWorkspaces: [],
  closedWorkspaces: [],
  incompleteRemovals: [],
  ...overrides,
});

/** The server settings of the workspaces of `workspaceCatalog`. */
const serverSettings = ({
  openWorkspaces,
  closedWorkspaces,
  incompleteRemovals,
}: WorkspaceCatalog) => ({
  readWorkspaceCatalogSnapshot: () =>
    Effect.sync(() => ({
      catalogRevision: 0,
      workspaceOrder: [],
      workspaces: [
        ...openWorkspaces.map(({ workspaceId, workspaceName }) => ({
          workspaceId,
          workspaceName,
          closed: false,
        })),
        ...closedWorkspaces.map(({ workspaceId, workspaceName }) => ({
          workspaceId,
          workspaceName,
          closed: true,
        })),
        ...incompleteRemovals.map(({ workspace, record }) => ({
          workspaceId: workspace.workspaceId,
          workspaceName: workspace.workspaceName,
          closed: false,
          removal: record,
        })),
      ],
    })),
});

const createAdmission = (workspaceCatalog: WorkspaceCatalog) =>
  createWorkspaceAdmissionService({
    settingsConfig: serverSettings(workspaceCatalog),
    workspaceSettingsService: createWorkspaceSettingsServiceTestDouble({
      getWorkspaceCatalog: () => Effect.succeed(workspaceCatalog),
    }),
  });

describe("workspace admission service", () => {
  test("loads closed and incomplete removal workspaces", async () => {
    const admission = createAdmission(
      catalog({
        closedWorkspaces: [workspaceRecord("closed-ws", "/repos/closed")],
        incompleteRemovals: [
          {
            workspace: workspaceRecord("removing-ws", "/repos/removing"),
            record: {
              phase: "task_store",
              removeTaskWorktrees: true,
            },
          },
        ],
      }),
    );

    await Effect.runPromise(admission.initialize());

    expect(admission.isWorkspaceBlocked("closed-ws")).toBe(true);
    expect(admission.isWorkspaceBlocked("removing-ws")).toBe(true);
    expect(admission.isWorkspaceBlocked("open-ws")).toBe(false);
  });

  test("ownership reads permit closed workspaces but reject a remove reservation", async () => {
    const admission = createAdmission(
      catalog({
        closedWorkspaces: [workspaceRecord("closed-ws", "/repos/closed")],
      }),
    );
    const scope = { workspaceId: "closed-ws" };
    const read = () =>
      admission.resolveTaskStoreAccess({
        ...scope,
        access: "ownership",
        operation: "workspaceSessionStore.worktreeOwners",
      });
    expect(await Effect.runPromise(read())).toBe("ownership");
    await Effect.runPromise(admission.reserveWorkspace({ ...scope, operation: "remove" }));
    await expect(Effect.runPromise(read())).rejects.toThrow(
      "remove operation is already in progress",
    );
    admission.releaseReservation(scope.workspaceId);
    await Effect.runPromise(read());
  });

  test("blocks process starts for blocked workspaces", async () => {
    const admission = createAdmission(
      catalog({ closedWorkspaces: [workspaceRecord("closed-ws", "/repos/closed")] }),
    );

    await expect(Effect.runPromise(admission.acquireProcessStart("closed-ws"))).rejects.toThrow(
      "Workspace is closed: closed-ws",
    );
    await expect(
      Effect.runPromise(admission.acquireProcessStart("open-ws")),
    ).resolves.toBeUndefined();
  });

  test("admits process starts from the current server settings without a runner read", async () => {
    const current = catalog({ openWorkspaces: [workspaceRecord("ws", "/repos/ws")] });
    const admission = createWorkspaceAdmissionService({
      settingsConfig: serverSettings(current),
      workspaceSettingsService: { getWorkspaceCatalog: () => Effect.die("unexpected runner read") },
    });
    await Effect.runPromise(admission.checkProcessStart("ws"));
    await Effect.runPromise(admission.acquireProcessStart("ws"));

    // Another host of the same root closes the workspace.
    current.closedWorkspaces.push(...current.openWorkspaces.splice(0));
    await expect(Effect.runPromise(admission.checkProcessStart("ws"))).rejects.toThrow(
      "Workspace is closed: ws",
    );
  });

  test("checks a process start with the acquire rule and counts no start", async () => {
    const admission = createAdmission(
      catalog({ closedWorkspaces: [workspaceRecord("closed-ws", "/repos/closed")] }),
    );
    await Effect.runPromise(admission.reserveWorkspace({ operation: "remove", workspaceId: "ws" }));

    await expect(Effect.runPromise(admission.checkProcessStart("closed-ws"))).rejects.toThrow(
      "Workspace is closed: closed-ws",
    );
    await expect(Effect.runPromise(admission.checkProcessStart("ws"))).rejects.toThrow(
      "remove operation is already in progress for ws",
    );
    await Effect.runPromise(admission.checkProcessStart("open-ws"));
    await expect(
      Effect.runPromise(admission.reserveWorkspace({ operation: "close", workspaceId: "open-ws" })),
    ).resolves.toBeUndefined();
  });

  test("reserves a workspace and rejects a second reservation", async () => {
    const admission = createAdmission(catalog());

    await Effect.runPromise(
      admission.reserveWorkspace({
        operation: "close",
        workspaceId: "ws",
      }),
    );

    await expect(
      Effect.runPromise(
        admission.reserveWorkspace({
          operation: "remove",
          workspaceId: "ws",
        }),
      ),
    ).rejects.toThrow("already in progress for ws");
    admission.releaseReservation("ws");
    await expect(
      Effect.runPromise(
        admission.reserveWorkspace({
          operation: "remove",
          workspaceId: "ws",
        }),
      ),
    ).resolves.toBeUndefined();
  });

  test("reservations block process starts and task store access", async () => {
    const admission = createAdmission(catalog());

    await Effect.runPromise(
      admission.reserveWorkspace({
        operation: "close",
        workspaceId: "ws",
      }),
    );

    await expect(Effect.runPromise(admission.acquireProcessStart("ws"))).rejects.toThrow(
      "already in progress for ws",
    );
    await expect(
      Effect.runPromise(
        admission.resolveTaskStoreAccess({
          access: "open",
          operation: "sqliteTaskRepository.listTasks",
          workspaceId: "ws",
        }),
      ),
    ).rejects.toThrow("already in progress for ws");
    await expect(
      Effect.runPromise(
        admission.resolveTaskStoreAccess({
          access: "open",
          operation: "sqliteTaskRepository.updateTask",
          workspaceId: "ws",
        }),
      ),
    ).rejects.toThrow("already in progress for ws");

    admission.releaseReservation("ws");
    await Effect.runPromise(
      admission.reserveWorkspace({
        operation: "remove",
        workspaceId: "ws",
      }),
    );
    await expect(
      Effect.runPromise(
        admission.resolveTaskStoreAccess({
          access: "open",
          operation: "sqliteTaskRepository.listTasks",
          workspaceId: "ws",
        }),
      ),
    ).rejects.toThrow("already in progress for ws");
  });

  test("rejects a lifecycle reservation while a process start is active", async () => {
    const admission = createAdmission(catalog());

    await Effect.runPromise(admission.acquireProcessStart("ws"));
    await expect(
      Effect.runPromise(admission.reserveWorkspace({ operation: "close", workspaceId: "ws" })),
    ).rejects.toThrow("A process is starting for ws. Wait for it to finish and retry.");

    admission.releaseProcessStart("ws");
    await expect(
      Effect.runPromise(
        admission.reserveWorkspace({
          operation: "close",
          workspaceId: "ws",
        }),
      ),
    ).resolves.toBeUndefined();
  });

  test("keeps administrative access local to its effect", async () => {
    const admission = createAdmission(
      catalog({ closedWorkspaces: [workspaceRecord("closed-ws", "/repos/closed")] }),
    );

    await Effect.runPromise(
      admission.reserveWorkspace({
        workspaceId: "closed-ws",
        operation: "close",
      }),
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const fiber = yield* Effect.forkChild(
            admission.withAdministrativeAccess(
              "closed-ws",
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(
                  admission.resolveTaskStoreAccess({
                    access: "open",
                    operation: "sqliteTaskRepository.listTasks",
                    workspaceId: "closed-ws",
                  }),
                ),
              ),
            ),
          );
          yield* Deferred.await(started);

          const ordinaryAccess = yield* Effect.result(
            admission.resolveTaskStoreAccess({
              access: "open",
              operation: "sqliteTaskRepository.listTasks",
              workspaceId: "closed-ws",
            }),
          );
          expect(ordinaryAccess._tag).toBe("Failure");

          yield* Deferred.succeed(release, undefined);
          expect(yield* Fiber.join(fiber)).toBe("administrative");
        }),
      ),
    );
  });

  test("keeps administrative access local to its service instance", async () => {
    const closed = catalog({ closedWorkspaces: [workspaceRecord("closed-ws", "/repos/closed")] });
    const admission = createAdmission(closed);
    const otherAdmission = createAdmission(closed);
    const access = {
      access: "open" as const,
      operation: "sqliteTaskRepository.listTasks",
      workspaceId: "closed-ws",
    };

    await Effect.runPromise(
      admission.reserveWorkspace({
        workspaceId: "closed-ws",
        operation: "close",
      }),
    );
    await Effect.runPromise(
      otherAdmission.reserveWorkspace({
        workspaceId: "closed-ws",
        operation: "close",
      }),
    );

    const [own, other] = await Effect.runPromise(
      admission.withAdministrativeAccess(
        "closed-ws",
        Effect.all([
          Effect.result(admission.resolveTaskStoreAccess(access)),
          Effect.result(otherAdmission.resolveTaskStoreAccess(access)),
        ]),
      ),
    );

    expect(own).toEqual(expect.objectContaining({ _tag: "Success", success: "administrative" }));
    expect(other._tag).toBe("Failure");
  });

  test("tracks block and unblock changes after initialization", async () => {
    const admission = createAdmission(catalog());

    await Effect.runPromise(admission.initialize());
    admission.blockWorkspace({
      reason: "closed",
      workspaceId: "new-closed",
    });
    expect(admission.isWorkspaceBlocked("new-closed")).toBe(true);

    admission.unblockWorkspace("new-closed");
    expect(admission.isWorkspaceBlocked("new-closed")).toBe(false);

    admission.blockWorkspace({
      reason: "removal",
      workspaceId: "removed",
    });
    admission.forgetWorkspace("removed");
    expect(admission.isWorkspaceBlocked("removed")).toBe(false);
  });
});
