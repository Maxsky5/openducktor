import { expect, test } from "bun:test";
import { type AzureDevOpsRepository, globalConfigSchema } from "@openducktor/contracts";
import { Effect } from "effect";
import { createAzureDevOpsConnectionAdapter } from "../../adapters/git-providers/azure-devops/connection";
import {
  memoryCredentialIndex,
  memoryProtectedStorage,
} from "../../adapters/git-providers/azure-devops/connection.test-support";
import { HostOperationError } from "../../effect/host-errors";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { inventoryOf } from "./runner-settings-reads";
import { createUnusedConnectionRemoval, movedWorkspaces } from "./unused-folder-connections";

const LOCAL = "00000000-0000-4000-8000-000000000001";
const REMOTE = "00000000-0000-4000-8000-000000000002";
const repository: AzureDevOpsRepository = {
  providerId: "azure_devops",
  deployment: "server",
  serviceUrl: "https://ado.example.test/installation",
  organization: "DefaultCollection",
  project: "Desktop",
  name: "app",
};
const configOf = (workspaceId: string) =>
  repoConfigFixture({
    workspaceId,
    git: { provider: { id: "azure_devops", enabled: true, autoDetected: false, repository } },
  });

/** The folder that each linked runner reports, by workspace. Null is an offline runner. */
type Folders = Record<string, Record<string, string | null>>;

const setup = async (folders: Folders, saved: Record<string, string[]>) => {
  const index = memoryCredentialIndex();
  const connection = createAzureDevOpsConnectionAdapter({
    clientId: undefined,
    credentialIndex: {
      ...index,
      list: (workspaceId) =>
        workspaceId === "broken"
          ? Effect.fail(new HostOperationError({ operation: "test", message: "Index is locked." }))
          : index.list(workspaceId),
    },
    protectedStorage: memoryProtectedStorage(),
    readOnlineFolders: () => Effect.succeed([]),
    fetchImplementation: async () =>
      Response.json({ id: "1", name: "app", project: { id: "2", name: "Desktop" } }),
  });
  for (const [workspaceId, paths] of Object.entries(saved))
    for (const repoPath of paths)
      await Effect.runPromise(
        connection.replacePat({ ...configOf(workspaceId), repoPath }, repository, "secret"),
      );
  const bindings = Object.entries(folders).flatMap(([workspaceId, byRunner]) =>
    Object.keys(byRunner).map((runnerId) => ({ workspaceId, runnerId })),
  );
  const values = [LOCAL, REMOTE].map((runnerId) => ({
    runnerId,
    runtimes: new Map(),
    checkouts: new Map(
      Object.entries(folders).flatMap(([workspaceId, byRunner]) => {
        const repoPath = byRunner[runnerId];
        if (!repoPath) return [];
        const checkout = {
          repoPath,
          worktreeBasePath: null,
          defaultWorktreeBasePath: "/worktrees",
          effectiveWorktreeBasePath: "/worktrees",
        };
        return [[workspaceId, checkout] as const];
      }),
    ),
  }));
  const failures: string[] = [];
  const remove = createUnusedConnectionRemoval({
    connection,
    readInventory: () => Effect.succeed(inventoryOf(bindings, values)),
    logFailure: (message) => Effect.sync(() => void failures.push(message)),
  });
  return {
    connection,
    failures,
    remove: (workspaces: Parameters<typeof remove>[0]) => Effect.runPromise(remove(workspaces)),
    left: async (workspaceId = "repo") =>
      (await Effect.runPromise(index.list(workspaceId))).map(({ scope }) => scope.split("\n")[1]),
  };
};

const changed = [{ config: configOf("repo") }];

test("a forgotten runner leaves only the connections of the other checkouts", async () => {
  const { remove, left, connection, failures } = await setup(
    { repo: { [LOCAL]: "/desktop" } },
    { repo: ["/laptop", "/laptop/desktop", "/desktop"], other: ["/laptop"] },
  );
  await remove(changed);
  expect(await left()).toEqual(["/desktop"]);
  expect(await left("other")).toEqual(["/laptop"]);
  // A server read has no checkout. Before, it could not choose between the connections.
  const read = connection.getState({ ...configOf("repo"), repoPath: null }, repository);
  expect(await Effect.runPromise(read)).toEqual({ status: "connected", account: null });
  expect(failures).toEqual([]);
});

test("a workspace without a checkout keeps no connection", async () => {
  const { remove, left } = await setup({}, { repo: ["/laptop"] });
  await remove(changed);
  expect(await left()).toEqual([]);
});

test("an offline checkout keeps every connection, because its folder is unknown", async () => {
  const { remove, left } = await setup(
    { repo: { [LOCAL]: "/desktop", [REMOTE]: null } },
    { repo: ["/laptop", "/desktop"] },
  );
  await remove(changed);
  expect(await left()).toEqual(["/laptop", "/desktop"]);
});

test("a failure is logged and does not stop the next workspace", async () => {
  const { remove, left, failures } = await setup({}, { repo: ["/laptop"] });
  await remove([{ config: configOf("broken") }, ...changed]);
  expect(await left()).toEqual([]);
  expect(failures).toEqual([
    "Could not remove the unused Azure DevOps connections of workspace broken: Index is locked.",
  ]);
});

test("only a settings save that moves the checkout leaves a folder", () => {
  const config = configOf("repo");
  const moved = (checkout: { repoPath?: string; worktreeBasePath?: { type: "clear" } }) =>
    movedWorkspaces({
      current: { ...globalConfigSchema.parse({ version: 4 }), workspaces: { repo: config } },
      edits: {
        workspaces: {
          repo: { checkout: { runnerId: LOCAL, expectedRepoPath: "/old", ...checkout } },
        },
      },
    });
  expect(moved({ repoPath: "/new" })).toEqual([{ config, leftFolder: "/old" }]);
  expect(moved({ repoPath: "/old" })).toEqual([]);
  expect(moved({ worktreeBasePath: { type: "clear" } })).toEqual([]);
});
