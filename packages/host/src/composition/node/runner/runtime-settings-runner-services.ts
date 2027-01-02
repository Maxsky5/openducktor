import type { MachineSessionFoldersPort } from "../../../ports/session-folders-port";
import { homedir } from "node:os";
import { Effect } from "effect";
import { usageHistoryKeys } from "../../../adapters/usage/usage-locations";
import type { UsageIndexProgress } from "@openducktor/contracts";
import {
  createServerAgentRuntimesReader,
  createServerModelChoiceReads,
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
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";
import type { UsageIndexPort } from "../../../ports/usage-index-port";
import { createNodeModelCatalogPreview } from "../../../adapters/runtimes/process-model-catalog-preview";
import { createModelCatalogPreviewService } from "../../../application/runtimes/model-catalog-preview-service";
import { createRuntimeDefinitionsService } from "../../../application/runtimes/runtime-definitions-service";
import { createRuntimeExecutableCheckService } from "../../../application/runtimes/runtime-executable-check-service";
import {
  type ReadModelPreferences,
  readModelPreferences,
} from "../../../application/runtimes/runtime-model-selection";
import { createRuntimeExecutableCommandHandlers } from "../../../interface/commands/runtime-executable-command-handlers";
import { guardModelCatalogPreview } from "../shared/user-path-guards";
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

/** The inputs of the runtimes of the runner. */
export type NodeRunnerRuntimeInputs = {
  readonly runtimeProfiles: RuntimeProfileService;
  /** The model choices that apply to each profile of this runner. */
  readonly readModelPreferences: ReadModelPreferences;
  readonly agentRuntimes: AgentRuntimesReaderPort;
  readonly repoConfigs: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
};

/**
 * The runtime settings services of the runner. The secrets of a profile never leave the runner: a
 * plan has none, and a commit plans its edit again. The Usage progress goes to the clients of the
 * server as host events.
 */
export const createRuntimeSettingsRunnerServices = (
  link: Pick<ServerLinkPort, "server" | "serverSupports" | "publishHostEvent">,
  machine: {
    git: GitPort;
    worktreeBases: WorktreeBasesPort;
    sessionFolders: MachineSessionFoldersPort;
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
    sessionFolders: machine.sessionFolders,
    runtimeProfileService: tools.runtimeProfiles,
    taskOwnership: createServerTaskReads(link.server),
    now: Date.now,
  });
  const runtimeDefinitionsService = createRuntimeDefinitionsService();
  const { toolDiscovery, userEnvironment } = machine.localTools;
  const runtimeInputs: NodeRunnerRuntimeInputs = {
    runtimeProfiles: tools.runtimeProfiles,
    readModelPreferences: readModelPreferences(
      tools.runtimeProfiles,
      createServerModelChoiceReads(link),
    ),
    agentRuntimes: createServerAgentRuntimesReader(link.server),
    repoConfigs: createServerWorkspaceSettingsReads(link.server, machine),
  };
  const modelCatalogPreview = createModelCatalogPreviewService({
    readModelPreferences: runtimeInputs.readModelPreferences,
    gitPort: machine.git,
    homeDirectory: homedir,
    runtimeDefinitionsService,
    readModels: guardModelCatalogPreview(
      createNodeModelCatalogPreview({
        toolDiscovery,
        clientVersion: tools.clientVersion,
        runtimeProfileService: tools.runtimeProfiles,
      }),
      userEnvironment,
    ),
  });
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
      ...createAgentRuntimePreviewModelsCommandHandlers(modelCatalogPreview),
      ...createRuntimeExecutableCommandHandlers(
        createRuntimeExecutableCheckService({
          runtimeDefinitionsService,
          runtimeHealth: tools.runtimeHealth,
          toolDiscovery,
          readEnv: tools.readEnv,
        }),
      ),
    },
    runtimeInputs,
    /** Saves the runner part of each settings save of the server. */
    runnerSettingsCommit: createRunnerSettingsCommit(tools.runtimeProfiles, tools.runnerSettings),
    /** The Usage index, whose enabled runtimes follow each settings commit of the server. */
    usageIndex,
    shutdownUsageIndex: () => usageIndex.shutdown(),
  };
};
