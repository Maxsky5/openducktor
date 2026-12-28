import { expect, test } from "bun:test";
import type { CloneRepository } from "@openducktor/contracts";
import { Effect } from "effect";
import { validCloneRepository } from "../../adapters/git-providers/workspace-provider-detection";
import {
  createGitPortTestDouble,
  createWorkspaceSettingsServiceTestDouble,
  unexpectedEffectCall,
  unexpectedSyncCall,
} from "../../test-support/service-test-doubles";
import { createWorkspaceCheckoutService } from "./workspace-checkout-service";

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
