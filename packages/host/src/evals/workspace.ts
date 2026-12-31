import { Effect } from "effect";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import type { WorkspaceSessionLaunchRequest } from "@openducktor/contracts";
import type { McpRequestObserver } from "@openducktor/mcp-server";
import type { readEvaluationProfile } from "./profiles";
import { createEvaluationBridge, type DelegationSimulation } from "./bridge";
import { createNodeEffectHostCommandRouter } from "../composition/node/create-node-effect-host-command-router";
import { observeTurn } from "./turn";
import { createSharedSettingsFixture } from "../test-support/shared-settings-fixture";
import { repoConfigFixture } from "../test-support/repo-config-fixture";
import { createDefaultGlobalConfig } from "../config/global-config";
import { initGitRepository } from "../test-support/git-repository-fixture";
import { TEST_RUNNER_ID } from "../test-support/runner-id";
import { createBrowserEngineTestDouble } from "../test-support/browser-engine-test-double";

export type EvaluationTarget = Exclude<
  Effect.Success<ReturnType<typeof readEvaluationProfile>>,
  { list: unknown }
>;

async function prepareWorkspace(cwd: string) {
  const root = join(cwd, crypto.randomUUID());
  const repoPath = join(root, "repo");
  const configRoot = join(root, "config");
  await mkdir(repoPath, { recursive: true });
  initGitRepository(repoPath, "main");
  await writeFile(
    join(repoPath, "client.ts"),
    "export function connect(url: string) {\n  const socket = new WebSocket(url);\n  socket.onclose = () => setTimeout(() => connect(url), 1000);\n  return socket;\n}\n",
  );
  const config = createDefaultGlobalConfig();
  config.workspaces.demo = repoConfigFixture({
    workspaceId: "demo",
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
  });
  const settings = await createSharedSettingsFixture({
    config,
    configPath: join(configRoot, "config.json"),
  });
  await settings.cleanup();

  return { root, configRoot };
}

function workspaceRequest(
  { model, effort, profile }: EvaluationTarget,
  prompt: string,
): WorkspaceSessionLaunchRequest {
  const { runtimeKind, id: runtimeProfileId } = profile;
  return {
    workspaceId: "demo",
    runnerId: TEST_RUNNER_ID,
    draftId: crypto.randomUUID(),
    runtimeKind,
    runtimeProfileId,
    location: "local_repo_root",
    targetBranch: { branch: "main" },
    customAgentRoleId: null,
    selectedModel: {
      runtimeKind,
      runtimeProfileId,
      providerId: model.providerId,
      modelId: model.modelId,
      variant: effort,
    },
    parts: [{ kind: "text", text: prompt }],
  };
}

export async function runWorkspaceTurn({
  prompt,
  cwd,
  target,
  tools,
  observe,
}: {
  prompt: string;
  cwd: string;
  target: EvaluationTarget;
  tools: DelegationSimulation;
  observe: McpRequestObserver;
}) {
  const { root, configRoot } = await prepareWorkspace(cwd);
  const { runtimeProfileSource, processEnv, redact } = target;
  const bridge = createEvaluationBridge(tools, observe);
  const turn = observeTurn(target.profile.id, redact);
  const router = await Effect.runPromise(
    createNodeEffectHostCommandRouter({
      configDirScope: "test",
      eventBus: turn.eventBus,
      lifecycleLogger: {
        info: () => Effect.void,
        error: (msg) => Effect.sync(() => console.error(redact(msg))),
      },
      processEnv: { ...processEnv, OPENDUCKTOR_CONFIG_DIR: configRoot },
      mcpBridgeDiscoveryMode: "production",
      runtimeProfileSource,
      ...bridge,
      onBackgroundFailure: (err) => Effect.sync(() => turn.fail(err.message)),
      taskEventPublicationReporter: { report: () => Effect.void },
      terminalPty: { start: () => Effect.die("No terminal in evals") },
      processNativeDirectory: join(root, "native"),
      browserEngine: () => Effect.succeed(createBrowserEngineTestDouble().engine),
    }),
  );
  try {
    await Effect.runPromise(router.initialize());
    await turn.waitForRuntime();
    const result = await Effect.runPromise(
      router.dispatch("workspace_session_launch", workspaceRequest(target, prompt)),
    );

    if (result.status !== "completed")
      throw new Error(redact(result.failure?.message ?? "Workspace launch did not complete."));
    return await turn.waitForAnswer();
  } finally {
    await Effect.runPromise(router.dispose());
  }
}
