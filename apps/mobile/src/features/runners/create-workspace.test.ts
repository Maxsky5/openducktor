import { describe, expect, mock, test } from "bun:test";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createWorkspaceRecordFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { workspaceCatalogQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import type { CloneRepository, GitProviderConfig, WorkspaceRecord } from "@openducktor/contracts";
import { createWorkspace } from "./create-workspace";

describe("createWorkspace", () => {
  const SETUP = "d1b7a7a0-37ab-4c1f-9c4e-0f3b6b1c2a11";
  const github: GitProviderConfig = {
    id: "github",
    enabled: true,
    autoDetected: true,
    repository: { host: "github.com", owner: "example", name: "demo" },
  };
  const gitlab: GitProviderConfig = {
    id: "gitlab",
    enabled: true,
    autoDetected: true,
    repository: {
      providerId: "gitlab",
      instanceUrl: "https://gitlab.com",
      projectPath: "example/demo",
    },
  };
  const run = async ({
    answers,
    config = github,
    clone = true,
    ready = true,
    detect,
    commitError = null,
    openWorkspaces = [],
    repository = { provider: "github", url: "https://github.com/example/demo.git" },
  }: {
    answers: boolean[];
    config?: GitProviderConfig | null;
    clone?: boolean;
    ready?: boolean;
    detect?: () => Promise<never>;
    commitError?: string | null;
    openWorkspaces?: WorkspaceRecord[];
    repository?: CloneRepository;
  }) => {
    const session = { setupId: SETUP, runnerId: TEST_RUNNER_ID, repoPath: "/projects/demo" };
    let revision = 0;
    const set = mock(async (_input: { revision: number; selection: unknown }) => ({
      ...session,
      revision: ++revision,
    }));
    const commit = mock(async (_input: { revision: number }) => ({
      workspace: commitError ? null : createWorkspaceRecordFixture({ workspaceId: "demo" }),
      registrationSaved: !commitError,
      settingsSaved: !commitError,
      credentialsSaved: !commitError,
      phase: commitError ? ("settings" as const) : ("complete" as const),
      error: commitError,
    }));
    const begin = mock(async () => ({ ...session, revision }));
    const discard = mock(async () => undefined);
    const confirm = mock(async () => answers.shift() ?? false);
    const onCloned = mock((_path: string) => {});
    const connection = createTestClientConnection({
      client: {
        workspaceCatalogGet: async () => ({
          catalogRevision: 1,
          openWorkspaces,
          closedWorkspaces: [],
          incompleteRemovals: [],
        }),
        filesystemResolvePath: async () => null,
        workspaceResolvePath: async () => ({ kind: "new" as const }),
        workspaceProviderSetupBegin: begin,
        workspaceProviderSetupDetect:
          detect ??
          (async () => ({
            outcome: config ? ("detected" as const) : ("none" as const),
            candidates: config ? [{ config, remoteNames: ["origin"] }] : [],
            gitlabOrigin: null,
          })),
        gitlabAccountsList: async () => [
          {
            accountId: "0b3f6f3e-6f0a-4a53-9d0b-5b1a3c2d4e5f",
            instanceUrl: "https://gitlab.com",
            userId: 7,
            username: "demo",
            displayName: "Demo",
            authKind: "token",
            tokenExpiresAt: null,
          },
        ],
        workspaceProviderSetupSet: set,
        workspaceProviderSetupStatus: async () => ({
          health: {
            providerId: "github",
            enabled: true,
            available: ready,
            authenticated: ready,
            repositoryMappingValid: ready,
            ...(!ready && { reason: "Sign in to GitHub on the host." }),
            executablePath: null,
            version: null,
            account: null,
          },
          connection: null,
        }),
        workspaceProviderSetupCommit: commit,
        workspaceProviderSetupDiscard: discard,
      },
    });
    // Another client can save the workspace after this device cached the catalog.
    connection.queryClient.setQueryData(workspaceCatalogQueryOptions().queryKey, {
      catalogRevision: 0,
      openWorkspaces: [],
      closedWorkspaces: [],
      incompleteRemovals: [],
    });
    const result = await createWorkspace(
      connection.queryClient,
      {
        workspaceId: "demo",
        workspaceName: "Demo",
        branch: "main",
        source: clone
          ? {
              kind: "clone",
              runnerId: TEST_RUNNER_ID,
              destination: "/projects/demo",
              repository,
            }
          : { kind: "folder", runnerId: TEST_RUNNER_ID, repoPath: "/projects/demo" },
      },
      { confirm, onCloned },
    ).then(
      () => null,
      (cause: Error) => cause.message,
    );
    await connection.dispose();
    return {
      error: result,
      selections: set.mock.calls.map(([input]) => input.selection),
      commits: commit.mock.calls.map(([input]) => input.revision),
      questions: confirm.mock.calls.length,
      begins: begin.mock.calls.length,
      discards: discard.mock.calls.length,
      cloned: onCloned.mock.calls,
    };
  };

  test("uses the provider of the cloned repository without a question", async () => {
    expect(await run({ answers: [] })).toEqual({
      error: null,
      selections: [{ kind: "configured", config: github }],
      commits: [1],
      questions: 0,
      begins: 1,
      discards: 1,
      cloned: [["/projects/demo"]],
    });
  });

  test("a retry after a lost reply does not clone again when the workspace exists", async () => {
    const result = await run({
      answers: [],
      openWorkspaces: [createWorkspaceRecordFixture({ workspaceId: "demo" })],
    });
    expect(result).toMatchObject({ begins: 0, commits: [], cloned: [] });
    expect(result.error).toContain("workspace ID is in use");
  });

  test("links the only saved GitLab account", async () => {
    const { selections } = await run({
      answers: [],
      config: gitlab,
      repository: { provider: "gitlab", url: "git@gitlab.com:example/demo.git" },
    });
    expect(selections).toEqual([
      {
        kind: "configured",
        config: { ...gitlab, settings: { accountId: "0b3f6f3e-6f0a-4a53-9d0b-5b1a3c2d4e5f" } },
      },
    ]);
  });

  test("asks when the detected provider is not the chosen one", async () => {
    const repository: CloneRepository = {
      provider: "gitlab",
      url: "https://git.example.com/example/demo.git",
    };
    expect(await run({ answers: [true], repository })).toMatchObject({
      error: null,
      questions: 1,
      commits: [1],
    });
  });

  test("a declined provider changes nothing", async () => {
    const result = await run({ answers: [false, true], clone: false });
    expect(result).toMatchObject({ error: null, selections: [], commits: [0], cloned: [] });
  });

  test("closing the questions of a folder stops the setup", async () => {
    const result = await run({ answers: [false, false], clone: false });
    expect(result).toMatchObject({
      selections: [],
      commits: [],
      questions: 2,
      discards: 1,
      cloned: [],
    });
    expect(result.error).toContain("No workspace was created.");
  });

  test("a failed creation reports the error and keeps the clone for a retry", async () => {
    const result = await run({ answers: [], commitError: "Settings are read-only." });
    expect(result).toMatchObject({
      error: "Settings are read-only.",
      commits: [1],
      discards: 1,
      cloned: [["/projects/demo"]],
    });
  });

  test("a folder without a known provider needs no question", async () => {
    const result = await run({ answers: [], config: null, clone: false });
    expect(result).toMatchObject({ error: null, questions: 0, commits: [0] });
  });

  test("an unready provider is removed only after the user continues without it", async () => {
    const result = await run({ answers: [true], ready: false });
    expect(result).toMatchObject({ error: null, commits: [2] });
    expect(result.selections.at(-1)).toEqual({ kind: "none" });
  });

  test("stopping keeps the clone for a retry and discards the setup", async () => {
    const result = await run({ answers: [false], ready: false });
    expect(result).toMatchObject({
      questions: 1,
      commits: [],
      discards: 1,
      cloned: [["/projects/demo"]],
    });
    expect(result.error).toContain("Sign in to GitHub on the host.");
  });

  test("a failed detection asks before it continues", async () => {
    const detect = async () => {
      throw new Error("Git failed.");
    };
    expect(await run({ answers: [true], detect })).toMatchObject({
      error: null,
      questions: 1,
      commits: [0],
    });
  });
});
