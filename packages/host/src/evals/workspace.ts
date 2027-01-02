import { Effect } from "effect";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import {
  ROUTINE_DEFAULT_SESSIONS_TO_KEEP,
  type RoutineSettings,
  type WorkspaceSessionLaunchRequest,
} from "@openducktor/contracts";
import type { CreateNodeHostCommandRouterInput } from "../composition/node/node-host-command-router-types";
import type { McpRequestObserver } from "@openducktor/mcp-server";
import type { readEvaluationProfile } from "./profiles";
import {
  createEvaluationBridge,
  createRoutineEvaluationBridge,
  type DelegationSimulation,
} from "./bridge";
import { createNodeEffectHostCommandRouter } from "../composition/node/create-node-effect-host-command-router";
import { type AgentSessionLiveReplyTarget, observeTurn } from "./turn";
import { createSharedSettingsFixture } from "../test-support/shared-settings-fixture";
import { repoConfigFixture } from "../test-support/repo-config-fixture";
import { createDefaultGlobalConfig } from "../config/global-config";
import { initGitRepository, runFixtureGit } from "../test-support/git-repository-fixture";
import { TEST_RUNNER_ID } from "../test-support/runner-id";
import { createBrowserEngineTestDouble } from "../test-support/browser-engine-test-double";

export type EvaluationTarget = Exclude<
  Effect.Success<ReturnType<typeof readEvaluationProfile>>,
  { list: unknown }
>;

const WORKSPACE_ID = "demo";

async function prepareWorkspace(cwd: string) {
  const root = join(cwd, crypto.randomUUID());
  const repoPath = join(root, "repo");
  const configRoot = join(root, "config");
  await mkdir(repoPath, { recursive: true });
  await writeFile(
    join(repoPath, "client.ts"),
    "export function connect(url: string) {\n  const socket = new WebSocket(url);\n  socket.onclose = () => setTimeout(() => connect(url), 1000);\n  return socket;\n}\n",
  );
  // OpenCode has its own scheduler. An agent that uses it would leave a real hourly prompt on this
  // computer after the run.
  await writeFile(join(repoPath, "opencode.json"), JSON.stringify({ automations: false }));
  initGitRepository(repoPath, "main");
  runFixtureGit(repoPath, "add", ".");
  runFixtureGit(repoPath, "commit", "-q", "-m", "Add the files");
  // A Routine starts its worktrees from the default target branch, which is `origin/main`.
  const originPath = join(root, "origin.git");
  runFixtureGit(root, "init", "-q", "--bare", originPath);
  runFixtureGit(repoPath, "remote", "add", "origin", originPath);
  runFixtureGit(repoPath, "push", "-q", "-u", "origin", "main");
  const config = createDefaultGlobalConfig();
  config.workspaces[WORKSPACE_ID] = repoConfigFixture({
    workspaceId: WORKSPACE_ID,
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
    workspaceId: WORKSPACE_ID,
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

type EvaluationHost = Effect.Success<ReturnType<typeof createNodeEffectHostCommandRouter>>;
type Turn = ReturnType<typeof observeTurn>;

/** Starts one host with an empty database, runs `use`, and stops the host. */
async function withEvaluationHost<Result>(
  {
    cwd,
    target,
    turn,
    bridge,
  }: {
    cwd: string;
    target: EvaluationTarget;
    turn: Turn;
    bridge: Pick<CreateNodeHostCommandRouterInput, "mcpHostBridge" | "mcpDelegation">;
  },
  use: (host: EvaluationHost) => Promise<Result>,
): Promise<Result> {
  const { root, configRoot } = await prepareWorkspace(cwd);
  const { runtimeProfileSource, processEnv, redact } = target;
  const host = await Effect.runPromise(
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
    await Effect.runPromise(host.initialize());
    await turn.waitForRuntime();
    return await use(host);
  } finally {
    await Effect.runPromise(host.dispose());
  }
}

async function askAgent(
  host: EvaluationHost,
  turn: Turn,
  target: EvaluationTarget,
  prompt: string,
) {
  const result = await Effect.runPromise(
    host.dispatch("workspace_session_launch", workspaceRequest(target, prompt)),
  );
  if (result.status !== "completed")
    throw new Error(target.redact(result.failure?.message ?? "Workspace launch did not complete."));
  return await turn.waitForAnswer();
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
  const turn = observeTurn(target.profile.id, target.redact);
  const bridge = createEvaluationBridge(tools, observe);
  return await withEvaluationHost({ cwd, target, turn, bridge }, (host) =>
    askAgent(host, turn, target, prompt),
  );
}

/** A Routine that exists before the turn. The other settings have the defaults of the tools. */
export type RoutineSeed = Pick<RoutineSettings, "name" | "prompt" | "schedule"> & {
  paused?: boolean;
};

/**
 * Runs one turn with the real Routine tools. `reply` answers each request to change a Routine, and
 * the result has the Routines that the host saved.
 */
export async function runRoutineTurn({
  prompt,
  cwd,
  target,
  seeds,
  reply,
  observe,
}: {
  prompt: string;
  cwd: string;
  target: EvaluationTarget;
  seeds: readonly RoutineSeed[];
  reply: "approve_once" | "reject";
  observe: McpRequestObserver;
}) {
  let approvals = 0;
  let answer: (request: AgentSessionLiveReplyTarget) => void = () => {
    throw new Error("The agent asked before the host was ready.");
  };
  const turn = observeTurn(target.profile.id, target.redact, (request) => answer(request));
  const { profile, model, effort } = target;
  return await withEvaluationHost(
    { cwd, target, turn, bridge: createRoutineEvaluationBridge(observe) },
    async (host) => {
      answer = (request) => {
        approvals += 1;
        Effect.runPromise(
          host.dispatch("agent_session_live_reply_approval", { ...request, outcome: reply }),
        ).catch((cause) => turn.fail(String(cause)));
      };
      for (const { paused, ...seed } of seeds) {
        const { id: routineId } = await Effect.runPromise(
          host.dispatch("routine_create", {
            workspaceId: WORKSPACE_ID,
            settings: {
              ...seed,
              model: {
                runtimeKind: profile.runtimeKind,
                runtimeProfileId: profile.id,
                providerId: model.providerId,
                modelId: model.modelId,
                variant: effort,
              },
              runnerId: TEST_RUNNER_ID,
              workLocation: "new_worktree",
              targetBranch: { branch: "main" },
              customAgentRoleId: null,
              sessionsToKeep: ROUTINE_DEFAULT_SESSIONS_TO_KEEP,
            },
          }),
        );
        if (paused)
          await Effect.runPromise(
            host.dispatch("routine_set_paused", {
              workspaceId: WORKSPACE_ID,
              routineId,
              paused,
            }),
          );
      }
      const outcome = await askAgent(host, turn, target, prompt);
      const routines = await Effect.runPromise(host.dispatch("routines_list", {}));
      return { ...outcome, approvals, routines };
    },
  );
}
