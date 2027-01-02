import { createSessionFoldersTestDouble } from "../../test-support/session-folders";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloneRepository, GitProviderRepository } from "@openducktor/contracts";
import { repositoryCloneUrl } from "@openducktor/core";
import { Effect } from "effect";
import { createFilesystemAdapter } from "../../adapters/filesystem/filesystem-adapter";
import { validCloneRepository } from "../../adapters/git-providers/workspace-provider-detection";
import {
  createGitPortTestDouble,
  createWorkspaceSettingsServiceTestDouble,
  unexpectedEffectCall,
  unexpectedSyncCall,
} from "../../test-support/service-test-doubles";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createWorkspaceCheckoutService, requireCheckoutRoot } from "./workspace-checkout-service";

test.each<[CloneRepository["provider"], string, string]>([
  // GitLab answers a project page address with a redirect to its `.git` address.
  ["gitlab", "https://gitlab.com/group/sub/demo", "https://gitlab.com/group/sub/demo.git"],
  ["gitlab", "https://gitlab.com/group/demo/", "https://gitlab.com/group/demo.git"],
  ["gitlab", "https://git.example:8443/group/demo", "https://git.example:8443/group/demo.git"],
  ["gitlab", "https://gitlab.com/group/demo.git", "https://gitlab.com/group/demo.git"],
  ["gitlab", "git@gitlab.com:group/demo", "git@gitlab.com:group/demo"],
  ["github", "https://github.com/org/demo", "https://github.com/org/demo"],
])("clones the %s address %s from %s", async (provider, url, cloned) => {
  const urls: string[] = [];
  const service = createWorkspaceCheckoutService({
    settings: createWorkspaceSettingsServiceTestDouble({}),
    config: {
      readRepoConfig: unexpectedEffectCall("config", "readRepoConfig"),
      applyConfigChange: unexpectedEffectCall("config", "applyConfigChange"),
    },
    git: createGitPortTestDouble({}),
    sessionFolders: createSessionFoldersTestDouble(),
    checkouts: {
      create: unexpectedEffectCall("checkouts", "create"),
      forget: unexpectedEffectCall("checkouts", "forget"),
    },
    isBound: unexpectedEffectCall("checkout", "isBound"),
    runnerSettings: { readValues: unexpectedEffectCall("runnerSettings", "readValues") },
    configuredRepository: () => unexpectedSyncCall("checkout", "configuredRepository"),
    validRepository: validCloneRepository,
    clone: (address, destination) =>
      Effect.sync(() => {
        urls.push(address);
        return { repoPath: destination };
      }),
    changed: unexpectedEffectCall("checkout", "changed"),
  });

  expect(await Effect.runPromise(service.clone({ provider, url }, "/repos/demo"))).toBe(
    "/repos/demo",
  );
  expect(urls).toEqual([cloned]);
});

test("names a folder that does not exist on the runner", async () => {
  const folder = join(tmpdir(), `odt-missing-${randomUUID()}`);
  const git = createGitPortTestDouble({
    canonicalizePath: createFilesystemAdapter().canonicalize,
  });
  const result = await Effect.runPromise(
    Effect.result(
      requireCheckoutRoot({ git, sessionFolders: createSessionFoldersTestDouble() }, folder),
    ),
  );
  if (result._tag === "Success") throw new Error("A missing folder has no repository.");
  expect(result.failure.message).toBe(
    `The folder ${folder} does not exist on this runner. Check the path.`,
  );
});

test("refuses a repository in the session folders when the user chooses it", async () => {
  const git = createGitPortTestDouble({
    canonicalizePath: (path) => Effect.succeed(path),
    readCheckout: (root) => Effect.succeed({ root, commonDirectory: `${root}/.git` }),
  });
  const sessionFolders = createSessionFoldersTestDouble({
    findInside: ({ directories }) => Effect.succeed(directories),
  });
  await expect(
    Effect.runPromise(requireCheckoutRoot({ git, sessionFolders }, "/data/session-folders/one")),
  ).rejects.toThrow("in the session folders of OpenDucktor: /data/session-folders/one");
});

const github: GitProviderRepository = { host: "github.com", owner: "acme", name: "demo" };
const selfManaged: GitProviderRepository = {
  providerId: "gitlab",
  instanceUrl: "https://git.example",
  projectPath: "group/demo",
};
const unknownAddress = "OpenDucktor does not know the SSH address of the configured repository.";

test.each([
  ["github", github, "https", ["https://github.com/acme/demo.git"], "stop after the clone"],
  ["github", github, "ssh", ["git@github.com:acme/demo.git"], "stop after the clone"],
  ["gitlab", selfManaged, "https", ["https://git.example/group/demo.git"], "stop after the clone"],
  ["gitlab", selfManaged, "ssh", [], unknownAddress],
] as const)(
  "an additional checkout clones the configured %s repository %j over %s",
  async (id, repository, protocol, addresses, failure) => {
    const urls: string[] = [];
    const service = createWorkspaceCheckoutService({
      settings: createWorkspaceSettingsServiceTestDouble({}),
      config: {
        readRepoConfig: () =>
          Effect.succeed(
            repoConfigFixture({
              git: {
                provider: { id, enabled: true, autoDetected: false, repository },
              },
            }),
          ),
        applyConfigChange: unexpectedEffectCall("config", "applyConfigChange"),
      },
      git: createGitPortTestDouble({}),
      sessionFolders: createSessionFoldersTestDouble(),
      checkouts: {
        create: unexpectedEffectCall("checkouts", "create"),
        forget: unexpectedEffectCall("checkouts", "forget"),
      },
      isBound: unexpectedEffectCall("checkout", "isBound"),
      runnerSettings: {
        readValues: () =>
          Effect.succeed({ runnerId: TEST_RUNNER_ID, checkouts: new Map(), runtimes: new Map() }),
      },
      configuredRepository: repositoryCloneUrl,
      validRepository: validCloneRepository,
      clone: (address) =>
        Effect.suspend(() => {
          urls.push(address);
          return Effect.fail(new Error("stop after the clone"));
        }),
      changed: unexpectedEffectCall("checkout", "changed"),
    });
    await expect(
      Effect.runPromise(
        service.attach({
          workspaceId: "repo",
          runnerId: TEST_RUNNER_ID,
          source: { kind: "clone", destination: "/repos/demo", protocol },
        }),
      ),
    ).rejects.toThrow(failure);
    expect(urls).toEqual([...addresses]);
  },
);
