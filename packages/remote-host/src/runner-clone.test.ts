import { expect, test } from "bun:test";
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { diffSettingsSnapshot } from "@openducktor/contracts";
import { Effect } from "effect";
import { createCheckout, createRunnerFixture, refusal } from "./runner-network.test-support";

const run = Effect.runPromise;

// The test migrates the stores of a server and two runners, and clones over a real Git process.
test("Git uses the selected runner for setup and a second configured checkout", async () => {
  const { server, root, connect } = await createRunnerFixture();
  const url = "https://github.example/org/demo.git";
  const upstream = await createCheckout(join(root, "source"));
  const useLocalGit = (name: string) =>
    writeFile(
      join(root, name, "gitconfig"),
      `[url "${pathToFileURL(upstream).href}"]\n    insteadOf = ${url}\n`,
    );
  const { runnerId } = await connect("alpha");
  const begin = (destination: string) =>
    server.dispatch("workspace_provider_setup_begin", {
      runnerId,
      kind: "clone",
      destination,
      repository: { provider: "github", url },
    });
  expect(await refusal(begin(join(root, "missing")))).toContain("Git clone failed");
  expect(await run(server.dispatch("workspace_list", {}))).toEqual([]);
  await useLocalGit("alpha");
  const first = join(root, "clone");
  const setup = await run(begin(first));
  expect(setup.repoPath).toBe(await realpath(first));
  const workspaceId = "demo";
  await run(
    server.dispatch("workspace_provider_setup_commit", {
      setupId: setup.setupId,
      revision: setup.revision,
      workspaceId,
      workspaceName: "Demo",
      defaultTargetBranch: { branch: "main" },
      agentDefaults: {},
    }),
  );
  const other = await connect("beta");
  const attach = (destination = join(root, "another")) =>
    server.dispatch("workspace_checkout_attach", {
      runnerId: other.runnerId,
      workspaceId,
      source: { kind: "clone", destination },
    });
  expect(await refusal(attach())).toContain("Configure the Git provider");
  const snapshot = await run(server.dispatch("workspace_get_settings_snapshot", {}));
  const config = structuredClone(snapshot);
  config.workspaces[workspaceId]!.git = {
    provider: {
      id: "github",
      enabled: true,
      autoDetected: false,
      repository: { host: "github.example", owner: "org", name: "demo" },
    },
  };
  expect(
    await run(
      server.dispatch("workspace_save_settings_snapshot", {
        snapshot: diffSettingsSnapshot(snapshot, config),
      }),
    ),
  ).toMatchObject({ type: "saved" });
  expect(await refusal(attach())).toContain("Git clone failed");
  await useLocalGit("beta");
  expect((await run(attach(join(root, "second clone")))).checkouts).toHaveLength(2);
  expect(await refusal(attach())).toContain("already has a checkout");
}, 15000);
