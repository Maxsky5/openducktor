import { homedir } from "node:os";
import { Effect } from "effect";
import { usageHistoryKeys } from "../../../adapters/usage/usage-locations";
import type { UsageIndexProgress } from "@openducktor/contracts";
import {
  createServerAgentRuntimesReader,
  createServerSettingsConfigReads,
  createServerTaskReads,
  createServerUsageCommitReads,
  createServerWorkspaceSettingsReads,
  type RunnerLocalCheckouts,
  type RunnerLocalValues,
} from "../../../adapters/runner-link/runner-side/server-reads";
import type { RuntimeProfileService } from "../../../application/runtimes/runtime-profile-service";
import { createRunnerRuntimeProfileSettings } from "../../../application/runtimes/runtime-profile-settings";
import { createRunnerSettingsCommit } from "../../../application/workspaces/runner-settings-commit";
import { createUsageReportService } from "../../../application/usage/usage-report-service";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-model";
import type { ServerLinkPort } from "../../../ports/server-request-port";
import { createRuntimeSettingsOperationHandlers } from "../../../interface/runner-link/runner/runtime-settings-operation-handlers";
import { createAgentRuntimePreviewModelsCommandHandlers } from "../../../interface/commands/agent-runtime-query-command-handlers";
import type { AgentRuntimesReaderPort } from "../../../ports/agent-runtimes-reader-port";
import type { GitPort } from "../../../ports/git-port";
import type { RunnerSettingsPort } from "../../../ports/runner-settings-port";
import type { RuntimeHealthPort } from "../../../ports/runtime-health-port";
import type { MachinePathsPort } from "../../../ports/machine-paths-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";
import type { UsageIndexPort } from "../../../ports/usage-index-port";
import { createHostRuntimeDefinitionsService } from "../shared/create-host-runtime-definitions-service";
import { createModelCatalogPreviewComposition } from "./model-catalog-preview-composition";
import { createNodeRuntimeExecutableCommandHandlers } from "./node-runtime-executable-command-handlers";
import type { NodeRunnerLocalTools } from "./local-tool-runner-commands";

/** The runtime profiles, the Usage index, and the runtime checks of the runner. */
export type NodeRunnerRuntimeSettingsTools = {
  /** The runtime profiles of the runner store, with their secrets. */
  runtimeProfiles: RuntimeProfileService;
  /** Saves the runtime profiles, the machine settings of each runtime kind, and the checkouts. */
  runnerSettings: Pick<RunnerSettingsPort, "commitSettings">;
  /** Builds the Usage index of the runtime history of this machine. */
  createUsageIndex(onProgress: (progress: UsageIndexProgress) => void): UsageIndexPort;
  runtimeHealth: RuntimeHealthPort;
  readEnv: () => NodeJS.ProcessEnv;
  clientVersion: string;
};

/** The inputs of the runtimes of the runner, which the server composition still builds. */
export type NodeRunnerRuntimeInputs = {
  readonly runtimeProfiles: RuntimeProfileService;
  readonly agentRuntimes: AgentRuntimesReaderPort;
  readonly repoConfigs: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
};

/**
 * The runtime settings services of the runner. The secrets of a profile never leave the runner: a
 * plan has none, and a commit plans its edit again. The Usage progress goes to the clients of the
 * server as host events.
 */
export const createRuntimeSettingsRunnerServices = (
  link: Pick<ServerLinkPort, "server" | "publishHostEvent">,
  machine: {
    git: GitPort;
    paths: MachinePathsPort;
    worktreeBases: WorktreeBasesPort;
    store: RunnerLocalCheckouts["store"] & RunnerLocalValues["store"];
    localTools: Pick<NodeRunnerLocalTools, "toolDiscovery" | "userEnvironment">;
    runtimeSettings: NodeRunnerRuntimeSettingsTools;
  },
) => {
  const tools = machine.runtimeSettings;
  const profiles = createRunnerRuntimeProfileSettings(tools.runtimeProfiles);
  const usageIndex = tools.createUsageIndex((payload) =>
    link.publishHostEvent({ channel: "openducktor://usage-index-progress", payload }),
  );
  const usageReport = createUsageReportService({
    index: usageIndex,
    settingsConfig: createServerSettingsConfigReads(link.server, machine),
    worktreeBases: machine.worktreeBases,
    runtimeProfileService: tools.runtimeProfiles,
    taskOwnership: createServerTaskReads(link.server),
    timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    now: Date.now,
  });
  const runtimeDefinitionsService = createHostRuntimeDefinitionsService();
  return {
    operations: createRuntimeSettingsOperationHandlers(
      profiles,
      usageIndex,
      usageReport,
      ({ runtime }) =>
        tools.runtimeProfiles
          .listActiveProfiles()
          .pipe(
            Effect.flatMap((profiles) =>
              usageHistoryKeys(
                tools.readEnv(),
                homedir(),
                runtime ? profiles.filter((profile) => profile.runtimeKind === runtime) : profiles,
              ),
            ),
          ),
      createServerUsageCommitReads(link.server).isLatestCommit,
    ),
    commands: {
      usage_sources_list: usageReport.listSources,
      ...createAgentRuntimePreviewModelsCommandHandlers(
        createModelCatalogPreviewComposition(
          machine.localTools,
          machine.git,
          runtimeDefinitionsService,
          tools.clientVersion,
          tools.runtimeProfiles,
        ),
      ),
      ...createNodeRuntimeExecutableCommandHandlers({
        runtimeDefinitionsService,
        runtimeHealth: tools.runtimeHealth,
        toolDiscovery: machine.localTools.toolDiscovery,
        readEnv: tools.readEnv,
      }),
    },
    runtimeInputs: {
      runtimeProfiles: tools.runtimeProfiles,
      agentRuntimes: createServerAgentRuntimesReader(link.server),
      repoConfigs: createServerWorkspaceSettingsReads(link.server, machine),
    } satisfies NodeRunnerRuntimeInputs,
    /** Saves the runner part of each settings save of the server. */
    runnerSettingsCommit: createRunnerSettingsCommit(tools.runtimeProfiles, tools.runnerSettings),
    /** The Usage index, whose enabled runtimes follow each settings commit of the server. */
    usageIndex,
    shutdownUsageIndex: () => usageIndex.shutdown(),
  };
};
