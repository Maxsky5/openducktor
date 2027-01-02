import { noModelSettings } from "../../test-support/model-settings-test-doubles";
import { createSessionFoldersTestDouble } from "../../test-support/session-folders";
import { describe, expect, mock, test } from "bun:test";
import { Effect } from "effect";
import {
  type AzureDevOpsConnectionState,
  type AzureDevOpsDeviceCode,
  type GitProviderHealth,
  type WorkspaceProviderSetupSelection,
  type WorkspaceProviderSetupCommit,
} from "@openducktor/contracts";
import { azureDevOpsConnectionConfigurationFingerprint } from "@openducktor/core";
import { createRepositoryFilesAdapter } from "../../adapters/filesystem/repository-files-adapter";
import { createWorkspaceProviderSetupService } from "./workspace-provider-setup-service";
import { createWorkspaceSettingsService } from "./workspace-settings-service";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { serverConfigOf } from "../../config/server-settings";
import { HostOperationError, type HostError } from "../../effect/host-errors";
import type { ServerConfig, SettingsConfigPort } from "../../ports/settings-config-port";
import type { WorkspaceProviderSetupCredentialsPort } from "../../ports/workspace-provider-setup-credentials-port";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import {
  createRunnerSettingsTestDouble,
  createWorkspaceCheckoutsTestDouble,
} from "../../test-support/runner-store-test-doubles";
import { createTestRunnerProfileSettings } from "../../test-support/runtime-profile-test-support";
import { createFilesystemPortTestDouble } from "../../test-support/service-test-doubles";
import { withSettingsConfigMutationTestMethods } from "../../test-support/settings-config-mutations";
import { testWorkflowSettings } from "../../test-support/task-workflows";
import { serviceOnTestRunner } from "../../test-support/test-runner";

const healthy: GitProviderHealth = {
  providerId: "azure_devops",
  enabled: true,
  available: true,
  authenticated: true,
  repositoryMappingValid: true,
  executablePath: null,
  version: null,
  account: null,
};
const CLAIMED_REPOSITORY_KEY = "azure_devops::services::https://dev.azure.com::org::project::repo";
const failure = () =>
  new HostOperationError({ operation: "test.write", message: "Storage unavailable" });

function createWorkspaceProviderSetupHarness() {
  let config: ServerConfig = serverConfigOf(createDefaultGlobalConfig());
  const checkouts = createWorkspaceCheckoutsTestDouble();
  let failWrite = false;
  const write = mock((next: ServerConfig) =>
    Effect.suspend(() => {
      if (failWrite) return Effect.fail(failure());
      config = structuredClone(next);
      return Effect.succeed(config);
    }),
  );
  const port: SettingsConfigPort = withSettingsConfigMutationTestMethods({
    readConfig: () => Effect.sync(() => structuredClone(config)),
    updateConfig: (change) =>
      Effect.suspend(() =>
        write(change(structuredClone(config), Object.values(structuredClone(config).workspaces))),
      ),
  });
  let health: GitProviderHealth = { ...healthy };
  const checkHealth = mock((): Effect.Effect<GitProviderHealth, HostError> =>
    Effect.sync(() => health),
  );
  let connection: AzureDevOpsConnectionState = { status: "disconnected" };
  let failRelease = false;
  let failTransfer = false;
  const transfer = mock(() =>
    Effect.suspend(() => (failTransfer ? Effect.fail(failure()) : Effect.void)),
  );
  const release = mock(() =>
    Effect.suspend(() => (failRelease ? Effect.fail(failure()) : Effect.void)),
  );
  const complete = mock(() => Effect.void);
  const claim = mock<WorkspaceProviderSetupCredentialsPort["organizationConnections"]["claim"]>(
    () => Effect.succeed(CLAIMED_REPOSITORY_KEY),
  );
  const unclaim = mock((_connectionId: string) => Effect.void);
  const moveTo = mock<WorkspaceProviderSetupCredentialsPort["organizationConnections"]["moveTo"]>(
    () => Effect.void,
  );
  const discardOrganization = mock((_connectionId: string) => Effect.void);
  const clone = mock((): Effect.Effect<string, HostOperationError> => Effect.succeed("/clone"));
  const credentials: WorkspaceProviderSetupCredentialsPort = {
    transfer,
    release,
    complete,
    organizationConnections: {
      open: () => Effect.die("unexpected open"),
      get: () => Effect.die("unexpected read"),
      repositories: () => Effect.die("unexpected search"),
      claim,
      unclaim,
      moveTo,
      discard: discardOrganization,
      discardAll: () => Effect.void,
    },
    connection: {
      getState: () => Effect.sync(() => connection),
      getAuthorization: () => Effect.succeed({ headerValue: "secret", account: null }),
      replacePat: () =>
        Effect.sync(() => {
          connection = { status: "connected", account: null };
        }),
      startCloudSignIn: () =>
        Effect.sync(() => {
          const code = {
            attemptId: crypto.randomUUID(),
            verificationUri: "https://microsoft.com/devicelogin",
            userCode: "CODE",
            expiresAt: "2099-01-01T00:00:00Z",
          };
          connection = { status: "pending", deviceCode: code };
          return code;
        }),
      cancelCloudSignIn: () =>
        Effect.sync(() => {
          connection = { status: "disconnected" };
        }),
      disconnect: () => Effect.void,
      removeWorkspaceCredentials: () => Effect.void,
      removeUnusedCredentials: () => Effect.void,
      shutdown: () => Effect.void,
    },
  };
  const publish = mock(() => undefined);
  const runner = createTestRunnerProfileSettings({
    readValues: createRunnerSettingsTestDouble(checkouts, new Map(), {
      defaultWorktreeBasePath: (id) => `/worktrees/${id}`,
      resolveConfiguredPath: (value) => value,
    }).readValues,
    commitSettings: () => Effect.die(new Error("Workspace setup commits no runner setting.")),
  });
  const service = createWorkspaceProviderSetupService({
    checkout: {
      clone,
      attach: () => Effect.die("unexpected attach"),
    },
    sessionFolders: createSessionFoldersTestDouble(),
    git: {
      canonicalizePath: (value) => Effect.succeed(value),
      readCheckout: (root) => Effect.succeed({ root, commonDirectory: root + "/.git" }),
      readBranchRefs: () =>
        Effect.succeed({
          remotes: ["origin"],
          branches: [{ name: "origin/develop", isCurrent: false, isRemote: true }],
          remoteHeads: { origin: "develop" },
          head: { kind: "detached" },
        }),
    },
    newSetupId: () => crypto.randomUUID(),
    detectRepositories: () =>
      Effect.succeed({ outcome: "none", candidates: [], gitlabOrigin: null }),
    settings: serviceOnTestRunner(
      createWorkspaceSettingsService(
        port,
        {
          checkouts,
          runnerSettings: runner.runnerSettings,
          filesystem: createFilesystemPortTestDouble({
            canonicalize: (value) => Effect.succeed(value),
            exists: () => Effect.succeed(true),
            join: (...paths) => paths.join("/"),
          }),
        },
        testWorkflowSettings(),
        createRepositoryFilesAdapter(),
        runner.runtimeProfiles,
        noModelSettings,
      ),
    ),
    credentials,
    github: { health: () => ({ getStatus: checkHealth }) },
    azure: { health: () => ({ getStatus: checkHealth }) },
    gitlab: { health: () => ({ getStatus: checkHealth }) },
    areas: { list: () => Effect.succeed(["project\\area"]) },
    inspectGithub: () =>
      Effect.succeed({
        executablePath: null,
        version: null,
        authenticated: false,
        account: null,
        reason: "Install gh",
      }),
    publish,
  });
  return {
    service,
    credentials,
    claim,
    unclaim,
    moveTo,
    discardOrganization,
    clone,
    write,
    transfer,
    release,
    complete,
    publish,
    checkHealth,
    config: () => config,
    failWrite: (value: boolean) => {
      failWrite = value;
    },
    failTransfer: (value: boolean) => {
      failTransfer = value;
    },
    failRelease: (value: boolean) => {
      failRelease = value;
    },
    setHealth: (value: GitProviderHealth) => {
      health = value;
    },
  };
}

/** The folder that a test setup starts with. */
const setupFolder = { kind: "folder" as const, runnerId: TEST_RUNNER_ID, repoPath: "/repo" };

const azureSelection = {
  kind: "configured",
  config: {
    id: "azure_devops",
    enabled: true,
    autoDetected: false,
    repository: {
      providerId: "azure_devops",
      deployment: "services",
      serviceUrl: "https://dev.azure.com",
      organization: "org",
      project: "project",
      name: "repo",
    },
  },
} satisfies WorkspaceProviderSetupSelection;
const otherAzureSelection = {
  ...azureSelection,
  config: {
    ...azureSelection.config,
    repository: { ...azureSelection.config.repository, name: "other-repo" },
  },
} satisfies WorkspaceProviderSetupSelection;
const githubSelection = {
  kind: "configured",
  config: {
    id: "github",
    enabled: true,
    autoDetected: false,
    repository: { host: "github.com", owner: "owner", name: "repo" },
  },
} satisfies WorkspaceProviderSetupSelection;
const unavailable: GitProviderHealth = {
  ...healthy,
  available: false,
  reason: "Provider unavailable",
};
const details = (ref: { setupId: string; revision: number }): WorkspaceProviderSetupCommit => ({
  setupId: ref.setupId,
  revision: ref.revision,
  workspaceId: "repo",
  workspaceName: "Repository",
  defaultTargetBranch: { remote: "origin", branch: "develop" },
  agentDefaults: {},
  defaultModel: { runtimeKind: "opencode", providerId: "provider", modelId: "model" },
});

describe("workspace provider setup", () => {
  test("reads the repository default branch and saves the chosen default target branch", async () => {
    const h = createWorkspaceProviderSetupHarness();
    const ref = await Effect.runPromise(h.service.begin(setupFolder));
    expect(await Effect.runPromise(h.service.targetBranches(ref))).toEqual({
      repositoryDefault: {
        kind: "detected",
        targetBranch: { remote: "origin", branch: "develop" },
      },
      branches: [{ name: "origin/develop", isCurrent: false, isRemote: true }],
    });
    const chosen = { branch: "release" };
    const result = await Effect.runPromise(
      h.service.commit({ ...details(ref), defaultTargetBranch: chosen }),
    );
    expect(result.phase).toBe("complete");
    expect(h.config().workspaces.repo?.defaultTargetBranch).toEqual(chosen);
    expect(h.config().workspaces.repo?.branchAutoUpdate).toEqual({
      enabled: false,
      intervalMinutes: 5,
    });
  });
  test("saves the chosen automatic branch update with the workspace", async () => {
    const h = createWorkspaceProviderSetupHarness();
    const ref = await Effect.runPromise(h.service.begin(setupFolder));
    const branchAutoUpdate = { enabled: true, intervalMinutes: 5 };
    await Effect.runPromise(h.service.commit({ ...details(ref), branchAutoUpdate }));
    expect(h.config().workspaces.repo?.branchAutoUpdate).toEqual(branchAutoUpdate);
  });
  test.each(["github", "azure_devops"] as const)(
    "creates an unchanged %s workspace with accepted readiness after the provider becomes unavailable",
    async (providerId) => {
      const h = createWorkspaceProviderSetupHarness();
      const selection = providerId === "github" ? githubSelection : azureSelection;
      let ref = await Effect.runPromise(h.service.begin(setupFolder));
      ref = await Effect.runPromise(h.service.set(ref, selection));
      if (providerId === "azure_devops") await Effect.runPromise(h.service.pat(ref, "token"));
      h.setHealth({ ...healthy, providerId });
      expect((await Effect.runPromise(h.service.status(ref))).health?.available).toBe(true);
      h.setHealth({ ...unavailable, providerId });
      const result = await Effect.runPromise(h.service.commit(details(ref)));
      expect(result.phase).toBe("complete");
      expect(h.config().workspaces.repo?.git.provider).toEqual(selection.config);
      expect(h.checkHealth).toHaveBeenCalledTimes(1);
    },
  );
  test.each(["selection", "PAT", "sign-in", "disconnect"] as const)(
    "checks readiness again after a %s change",
    async (change) => {
      const h = createWorkspaceProviderSetupHarness();
      let ref = await Effect.runPromise(h.service.begin(setupFolder));
      ref = await Effect.runPromise(h.service.set(ref, azureSelection));
      await Effect.runPromise(h.service.pat(ref, "first-token"));
      await Effect.runPromise(h.service.status(ref));
      switch (change) {
        case "selection":
          ref = await Effect.runPromise(h.service.set(ref, otherAzureSelection));
          break;
        case "PAT":
          await Effect.runPromise(h.service.pat(ref, "replacement-token"));
          break;
        case "sign-in":
          await Effect.runPromise(h.service.signIn(ref));
          break;
        case "disconnect":
          await Effect.runPromise(h.service.disconnect(ref));
      }
      h.setHealth(unavailable);
      const result = await Effect.runPromise(h.service.commit(details(ref)));
      expect(result.registrationSaved).toBe(false);
      expect(result.error).toContain("Provider unavailable");
      expect(h.checkHealth).toHaveBeenCalledTimes(2);
      expect(h.write).not.toHaveBeenCalled();
    },
  );
  test.each(["unhealthy", "failed"] as const)(
    "does not reuse an earlier success after a %s readiness check",
    async (result) => {
      const h = createWorkspaceProviderSetupHarness();
      let ref = await Effect.runPromise(h.service.begin(setupFolder));
      ref = await Effect.runPromise(h.service.set(ref, azureSelection));
      await Effect.runPromise(h.service.pat(ref, "token"));
      await Effect.runPromise(h.service.status(ref));
      h.setHealth(unavailable);
      if (result === "failed") {
        h.checkHealth.mockImplementationOnce(() => Effect.fail(failure()));
        await expect(Effect.runPromise(h.service.status(ref))).rejects.toThrow(
          "Storage unavailable",
        );
      } else {
        expect((await Effect.runPromise(h.service.status(ref))).health?.available).toBe(false);
      }
      const outcome = await Effect.runPromise(h.service.commit(details(ref)));
      expect(outcome.registrationSaved).toBe(false);
      expect(outcome.error).toContain("Provider unavailable");
      expect(h.write).not.toHaveBeenCalled();
    },
  );
  test("does not reuse a late readiness reply after the repository changes", async () => {
    const h = createWorkspaceProviderSetupHarness();
    let ref = await Effect.runPromise(h.service.begin(setupFolder));
    ref = await Effect.runPromise(h.service.set(ref, azureSelection));
    await Effect.runPromise(h.service.pat(ref, "token"));
    await Effect.runPromise(h.service.status(ref));
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<GitProviderHealth>();
    h.checkHealth.mockImplementationOnce(() =>
      Effect.gen(function* () {
        entered.resolve();
        return yield* Effect.promise(() => finish.promise);
      }),
    );
    const checking = Effect.runPromise(Effect.result(h.service.status(ref)));
    await entered.promise;
    ref = await Effect.runPromise(h.service.set(ref, otherAzureSelection));
    h.setHealth(unavailable);
    finish.resolve(healthy);
    expect((await checking)._tag).toBe("Failure");
    const outcome = await Effect.runPromise(h.service.commit(details(ref)));
    expect(outcome.registrationSaved).toBe(false);
    expect(outcome.error).toContain("Provider unavailable");
    expect(h.checkHealth).toHaveBeenCalledTimes(3);
    expect(h.write).not.toHaveBeenCalled();
  });
  test("uses corrected details and models after an unsaved attempt", async () => {
    const h = createWorkspaceProviderSetupHarness();
    const ref = await Effect.runPromise(h.service.begin(setupFolder));
    h.failWrite(true);
    const failed = await Effect.runPromise(h.service.commit(details(ref)));
    expect(failed.registrationSaved).toBe(false);
    h.failWrite(false);
    const corrected = {
      ...details(ref),
      workspaceId: "corrected",
      workspaceName: "Corrected repository",
      defaultModel: { runtimeKind: "codex" as const, providerId: "openai", modelId: "o3" },
    };
    const result = await Effect.runPromise(h.service.commit(corrected));
    expect(result.workspace?.workspaceId).toBe("corrected");
    expect(h.config().workspaces.corrected).toMatchObject({
      workspaceName: "Corrected repository",
      defaultModel: corrected.defaultModel,
    });
    expect(h.config().workspaces.repo).toBeUndefined();
  });
  test("cancels sign-in startup on departure and holds the setup lock until cleanup finishes", async () => {
    const h = createWorkspaceProviderSetupHarness();
    let ref = await Effect.runPromise(h.service.begin(setupFolder));
    ref = await Effect.runPromise(h.service.set(ref, azureSelection));
    const entered = Promise.withResolvers<void>();
    const releasing = Promise.withResolvers<void>();
    const finishCleanup = Promise.withResolvers<void>();
    let cancel = () => {};
    h.credentials.connection.startCloudSignIn = () =>
      Effect.callback<AzureDevOpsDeviceCode, HostError>((resume) => {
        cancel = () => resume(Effect.fail(failure()));
        entered.resolve();
      });
    h.release.mockImplementation(() =>
      Effect.gen(function* () {
        cancel();
        releasing.resolve();
        yield* Effect.promise(() => finishCleanup.promise);
      }),
    );
    const start = Effect.runPromise(Effect.result(h.service.signIn(ref)));
    await entered.promise;
    const discard = Effect.runPromise(h.service.discard(ref.setupId));
    await releasing.promise;
    expect((await start)._tag).toBe("Failure");
    await expect(Effect.runPromise(h.service.set(ref, { kind: "none" }))).rejects.toThrow(
      "operation is running",
    );
    finishCleanup.resolve();
    await discard;
    await expect(Effect.runPromise(h.service.status(ref))).rejects.toThrow("no longer active");
    expect(h.write).not.toHaveBeenCalled();
  });
  test("reads and cancellation never register; skip saves details and models in one write", async () => {
    const h = createWorkspaceProviderSetupHarness();
    const ref = await Effect.runPromise(h.service.begin(setupFolder));
    await Effect.runPromise(h.service.detect(ref));
    await Effect.runPromise(h.service.github(ref, "github.com"));
    expect(h.write).not.toHaveBeenCalled();
    const result = await Effect.runPromise(h.service.commit(details(ref)));
    expect(result.phase).toBe("complete");
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(h.config().workspaces.repo?.git).toEqual({});
    expect(h.config().workspaces.repo?.defaultModel).toEqual(details(ref).defaultModel);
    expect(h.transfer).not.toHaveBeenCalled();
    expect(await Effect.runPromise(h.service.commit(details(ref)))).toEqual(result);
    expect(h.write).toHaveBeenCalledTimes(1);
    expect((await Effect.runPromise(h.service.progress(ref.setupId))).progress).toEqual(result);
    await Effect.runPromise(h.service.discard(ref.setupId));
    await expect(Effect.runPromise(h.service.progress(ref.setupId))).rejects.toThrow("not found");
    await Effect.runPromise(h.service.discard(ref.setupId));
    expect(h.write).toHaveBeenCalledTimes(1);
  });
  test("blocks enabled mapping failures and invalid snapshots but accepts disabled settings without authentication", async () => {
    const h = createWorkspaceProviderSetupHarness();
    let ref = await Effect.runPromise(h.service.begin(setupFolder));
    ref = await Effect.runPromise(h.service.set(ref, azureSelection));
    h.setHealth({
      ...healthy,
      available: false,
      repositoryMappingValid: false,
      reason: "Several remotes match",
    });
    const failed = await Effect.runPromise(h.service.commit(details(ref)));
    expect(failed.error).toContain("Several remotes match");
    expect(h.write).not.toHaveBeenCalled();
    ref = await Effect.runPromise(
      h.service.set(ref, { kind: "incomplete", providerId: "azure_devops" }),
    );
    expect((await Effect.runPromise(h.service.commit(details(ref)))).registrationSaved).toBe(false);
    ref = await Effect.runPromise(
      h.service.set(ref, {
        ...azureSelection,
        config: { ...azureSelection.config, enabled: false },
      }),
    );
    expect((await Effect.runPromise(h.service.commit(details(ref)))).phase).toBe("complete");
    expect(h.config().workspaces.repo?.git.provider?.enabled).toBe(false);
    expect(h.transfer).not.toHaveBeenCalled();
  });
  test("exposes failed writes and resumes credential transfer without registering twice", async () => {
    const h = createWorkspaceProviderSetupHarness();
    let ref = await Effect.runPromise(h.service.begin(setupFolder));
    ref = await Effect.runPromise(h.service.set(ref, azureSelection));
    await Effect.runPromise(h.service.pat(ref, "secret"));
    h.failWrite(true);
    expect((await Effect.runPromise(h.service.commit(details(ref)))).registrationSaved).toBe(false);
    h.failWrite(false);
    h.setHealth(unavailable);
    h.failTransfer(true);
    const partial = await Effect.runPromise(h.service.commit(details(ref)));
    expect(partial).toMatchObject({
      phase: "credentials",
      registrationSaved: true,
      settingsSaved: true,
      credentialsSaved: false,
    });
    expect(partial.workspace?.workspaceId).toBe("repo");
    h.failTransfer(false);
    const outcome = await Effect.runPromise(h.service.commit(details(ref)));
    expect(outcome.phase).toBe("complete");
    expect(Object.keys(h.config().workspaces)).toEqual(["repo"]);
    expect(h.write).toHaveBeenCalledTimes(2);
    expect(h.transfer).toHaveBeenCalledTimes(2);
    expect(h.complete).toHaveBeenCalledTimes(1);
    expect(h.checkHealth).toHaveBeenCalledTimes(1);
    const saved = structuredClone(h.config());
    await Effect.runPromise(h.service.discard(ref.setupId));
    await expect(Effect.runPromise(h.service.progress(ref.setupId))).rejects.toThrow("not found");
    await Effect.runPromise(h.service.discard(ref.setupId));
    expect(h.release).not.toHaveBeenCalled();
    expect(h.config()).toEqual(saved);
  });
  test("keeps cleanup failures retryable and prevents stale revisions and owned sign-in events", async () => {
    const h = createWorkspaceProviderSetupHarness();
    let ref = await Effect.runPromise(h.service.begin(setupFolder));
    ref = await Effect.runPromise(h.service.set(ref, azureSelection));
    const code = await Effect.runPromise(h.service.signIn(ref));
    const event = {
      workspaceId: ref.setupId,
      providerId: "azure_devops" as const,
      configurationFingerprint: azureDevOpsConnectionConfigurationFingerprint(
        ref.setupId,
        ref.repoPath,
        azureSelection.config.repository,
      ),
      attemptId: code.attemptId,
      state: { status: "connected" as const, account: "user" },
    };
    h.service.connectionUpdated(event);
    expect(h.publish).toHaveBeenCalledTimes(1);
    h.failRelease(true);
    await expect(Effect.runPromise(h.service.set(ref, { kind: "none" }))).rejects.toThrow(
      "Storage unavailable",
    );
    h.service.connectionUpdated(event);
    expect(h.publish).toHaveBeenCalledTimes(1);
    await expect(Effect.runPromise(h.service.status(ref))).rejects.toThrow("cleanup failed");
    h.failRelease(false);
    const old = ref;
    ref = await Effect.runPromise(h.service.set(ref, { kind: "none" }));
    await expect(Effect.runPromise(h.service.status(old))).rejects.toThrow("changed");
    await Effect.runPromise(h.service.discard(ref.setupId));
    await Effect.runPromise(h.service.discard(ref.setupId));
    expect(h.write).not.toHaveBeenCalled();
  });

  describe("with an organization connection", () => {
    const connectionId = "4b0b1d5a-1c49-4f43-9f7b-5f1d2d4f0c11";
    const setupClone = {
      kind: "clone" as const,
      runnerId: TEST_RUNNER_ID,
      destination: "/clone",
      repository: {
        provider: "azure_devops" as const,
        url: "https://dev.azure.com/org/project/_git/repo",
      },
      azureConnectionId: connectionId,
    };
    const run = Effect.runPromise;

    test("moves the connection once, when the setup selects the cloned repository", async () => {
      const h = createWorkspaceProviderSetupHarness();
      let ref = await run(h.service.begin(setupClone));
      expect(h.claim).toHaveBeenCalledWith(connectionId, setupClone.repository);
      ref = await run(h.service.set(ref, githubSelection));
      ref = await run(
        h.service.set(ref, {
          ...azureSelection,
          config: {
            ...azureSelection.config,
            repository: { ...azureSelection.config.repository, name: "other" },
          },
        }),
      );
      expect(h.moveTo).not.toHaveBeenCalled();
      ref = await run(h.service.set(ref, azureSelection));
      ref = await run(h.service.set(ref, azureSelection));
      expect(h.moveTo).toHaveBeenCalledTimes(1);
      expect(h.moveTo).toHaveBeenCalledWith(connectionId, {
        workspaceId: ref.setupId,
        repoPath: "/clone",
        git: { provider: azureSelection.config },
      });
      h.setHealth(healthy);
      expect((await run(h.service.commit(details(ref)))).phase).toBe("complete");
      expect(h.transfer).toHaveBeenCalledTimes(1);
      expect(h.complete).toHaveBeenCalledTimes(1);
      expect(h.discardOrganization).not.toHaveBeenCalled();
    });

    test("does not clone when the connection rejects the repository", async () => {
      const h = createWorkspaceProviderSetupHarness();
      h.claim.mockImplementation(() => Effect.fail(failure()));
      await expect(run(h.service.begin(setupClone))).rejects.toThrow("Storage unavailable");
      expect(h.clone).not.toHaveBeenCalled();
      expect(h.unclaim).not.toHaveBeenCalled();
    });

    test("returns the connection after a failed clone", async () => {
      const h = createWorkspaceProviderSetupHarness();
      h.clone.mockImplementation(() => Effect.fail(failure()));
      await expect(run(h.service.begin(setupClone))).rejects.toThrow("Storage unavailable");
      expect(h.unclaim).toHaveBeenCalledWith(connectionId);
      expect(h.discardOrganization).not.toHaveBeenCalled();
    });

    test("continues without a connection that the client discarded", async () => {
      const h = createWorkspaceProviderSetupHarness();
      h.moveTo.mockImplementation(() => Effect.fail(failure()));
      const ref = await run(h.service.begin(setupClone));
      await expect(run(h.service.set(ref, azureSelection))).rejects.toThrow("Storage unavailable");
      await run(h.service.set(ref, azureSelection));
      expect(h.moveTo).toHaveBeenCalledTimes(1);
    });

    test.each(["discard", "disconnect", "commit"] as const)(
      "removes an unused connection after %s",
      async (action) => {
        const h = createWorkspaceProviderSetupHarness();
        const ref = await run(h.service.begin(setupClone));
        if (action === "discard") await run(h.service.discard(ref.setupId));
        else if (action === "disconnect") await run(h.service.disconnect(ref));
        else await run(h.service.commit(details(ref)));
        expect(h.discardOrganization).toHaveBeenCalledTimes(1);
        expect(h.discardOrganization).toHaveBeenCalledWith(connectionId);
        expect(h.transfer).not.toHaveBeenCalled();
      },
    );
  });
});
