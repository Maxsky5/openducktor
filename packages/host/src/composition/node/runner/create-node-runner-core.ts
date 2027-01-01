import { createRunnerTransfers } from "../../../application/runner-steps/transfers/runner-transfer-operations";
import { createHash } from "node:crypto";
import { transferFiles } from "../../../adapters/attachments/transfer-files";
import { transferGit } from "../../../adapters/git/transfer-git";
import { createTransferStream } from "../../../adapters/runner-link/runner-side/runner-transfer-stream";
import { runPreparation } from "../../../interface/runner-link/runner/worktree-start-operation-handlers";
import { servePortStream } from "../../../adapters/runner-link/runner-side/runner-port-stream";
import { createLiveSessionPublisher } from "../shared/runtime-lifecycle-publisher";
import type { RelayedRunnerCommandName } from "@openducktor/contracts";
import { RUNNER_OPERATIONS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { openMediaFileStream } from "../../../adapters/filesystem/filesystem-adapter";
import { createRunnerResourceStreams } from "../../../interface/runner-link/runner/runner-resource-streams";
import type { RunnerLinkResponder } from "../../../ports/runner-link-channel-port";
import type { ServerLinkPort } from "../../../ports/server-request-port";
import {
  operationResponder,
  type OperationHandlers,
} from "../../../interface/runner-link/runner-link-operations";
import { ownedRunnerCommandHandlers } from "../../../interface/runner-link/runner-command-owners";
import { createRunnerCommandRunner } from "../../../interface/runner-link/runner/runner-command-runner";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { MachineRepositoryFilesPort } from "../../../ports/repository-files-port";
import type { MachinePathsPort } from "../../../ports/machine-paths-port";
import {
  createWorktreeBases,
  createWorktreeLocations,
} from "../../../application/runner-steps/worktrees/worktree-locations";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import {
  createFilesystemOperationHandlers,
  createRepositoryFileOperationHandlers,
  createWorktreeFileOperationHandlers,
} from "../../../interface/runner-link/runner/file-operation-handlers";
import { createTaskCleanupOperationHandlers } from "../../../interface/runner-link/runner/task-cleanup-operation-handlers";
import { createWorktreeHooks } from "../../../application/runner-steps/tasks/workflow-hooks";
import { createWorktreeStartOperationHandlers } from "../../../interface/runner-link/runner/worktree-start-operation-handlers";
import { createWorktreeActionRunner } from "../../../application/actions/worktree-action-runner";
import { createTaskGitOperationHandlers } from "../../../interface/runner-link/runner/task-git-operation-handlers";
import { createCheckoutReads } from "../../../application/runner-steps/git/checkout-reads";
import { createWorktreeStart } from "../../../application/runner-steps/git/worktree-start";
import { createLocalTaskMergeGit } from "../../../application/runner-steps/merge-detection/task-merge-git";
import { createLocalTaskCleanup } from "../../../application/runner-steps/tasks/task-cleanup-machine";
import { createLocalTaskGit } from "../../../application/runner-steps/tasks/task-git";
import { createLocalSessionWorktreeRemoval } from "../../../application/runner-steps/workspaces/workspace-session-worktree-removal";
import {
  createLocalToolRunnerCommandHandlers,
  type NodeRunnerLocalTools,
} from "./local-tool-runner-commands";
import {
  type HostLifecycleLogger,
  type HostShutdownStep,
  reportShutdownSteps,
} from "../../host-lifecycle";
import {
  createLiveOperationHandlers,
  type NodeRunnerLiveDeps,
} from "../../../interface/runner-link/runner/live-operation-handlers";
import { createSessionImportOperationHandlers } from "../../../interface/runner-link/runner/session-import-operation-handlers";
import { createSubagentActivations } from "../../../application/subagents/subagent-activation";
import { createRunnerWorkStartGuards } from "../../../interface/runner-link/runner/live-work-starts";
import { createRolePolicyOperationHandlers } from "../../../interface/runner-link/runner/role-policy-operation-handlers";
import {
  createRuntimeOperationHandlers,
  createRuntimeQueryOperationHandlers,
  createWorktreeGateOperationHandlers,
} from "../../../interface/runner-link/runner/runtime-operation-handlers";
import { createSessionAutomationCommandHandlers } from "../../../interface/commands/agent-session-live-command-handlers";
import { createWorktreeGates } from "../../../application/tasks/worktrees/task-session-lifecycle-coordinator";
import { readModelPreferences } from "../../../application/runtimes/runtime-model-selection";
import { createRuntimeQueryReads } from "../../../application/runner-steps/runtimes/runtime-query-reads";
import {
  createRunnerStoreOperationHandlers,
  type NodeRunnerStorePorts,
} from "../../../interface/runner-link/runner/runner-store-operation-handlers";
import { createRunnerSettingsOperationHandlers } from "../../../interface/runner-link/runner/runner-settings-operation-handlers";
import { createRunnerLiveInputs } from "../../../adapters/runner-link/runner-side/server-live-inputs";
import { createNodeRunnerLive, type NodeRunnerLiveFactory } from "./runner-live-composition";
import { createNodeRunnerMachinePorts, type NodeRunnerInput } from "./node-runner-input";
import {
  createRuntimeHostOperationHandlers,
  createRuntimeHostRunnerCommands,
} from "../../../interface/runner-link/runner/runtime-host-operation-handlers";
import {
  createRuntimeSettingsRunnerServices,
  type NodeRunnerRuntimeSettingsTools,
} from "./runtime-settings-runner-services";
import {
  createWorkspaceToolRunnerServices,
  type NodeRunnerWorkspaceToolPorts,
} from "./workspace-tool-runner-services";
import type { BrowserService } from "../../../application/browser/browser-service-types";
import {
  createBrowserRunnerServices,
  type NodeRunnerBrowserPorts,
} from "./browser-runner-services";
import { createWorkspaceSessionDraftRelease } from "../../../application/workspaces/workspace-session-draft-release";
import { createServerWorkspaceSessionReads } from "../../../adapters/runner-link/runner-side/server-reads";
import { createWorkspaceSessionDraftCommandHandlers } from "../../../interface/commands/workspace-session-draft-command-handlers";
import { createWorkspaceFileRunnerServices } from "./workspace-file-runner-services";
import { createRemoteFetchService } from "../../../application/git/remote-fetch-service";
import { createGitRunnerServices } from "./git-runner-services";
import { createSessionFactRunnerServices } from "./session-fact-runner-services";
import {
  createSessionToolRunnerServices,
  type NodeRunnerSessionToolPorts,
} from "./session-tool-runner-services";
import {
  createMcpBridgeRunnerServices,
  type NodeRunnerMcpBridgePorts,
} from "./mcp-bridge-runner-services";
import { lateBound } from "../shared/late-bound";
import { createRunnerSessionRolePolicies } from "../../../application/agent-sessions/session-role-policies";
import type { HostError, HostOperationErrorAggregate } from "../../../effect/host-errors";
import { withWorktreeDirectoryRelease } from "./worktree-directory-release";

/** The machine ports that the runner owns. The server reaches them only through runner operations. */
export type NodeRunnerMachinePorts = {
  git: MachineGitPort;
  worktreeFiles: MachineWorktreeFilePort;
  repositoryFiles: MachineRepositoryFilesPort;
  filesystem: FilesystemPort;
  paths: MachinePathsPort;
  localTools: NodeRunnerLocalTools;
  /** The runner store adapters: checkouts, runner settings, and branch claims. */
  store: NodeRunnerStorePorts;
  /** The PTY of the terminals and the staged files of the local attachments. */
  workspaceTools: NodeRunnerWorkspaceToolPorts;
  /** The runtime profiles, the Usage index, and the runtime checks. */
  runtimeSettings: NodeRunnerRuntimeSettingsTools;
  /** The browser engine and the config root of the browser files and the HTML previews. */
  browser: NodeRunnerBrowserPorts;
  /** The discovery file and the logs of the MCP host bridge. */
  mcpBridge: NodeRunnerMcpBridgePorts;
  /** The files of the generated images and the native Claude metadata. */
  sessionTools: NodeRunnerSessionToolPorts;
  /** The lifecycle log, and the process resources that the runner stops in its stop phases. */
  lifecycle: NodeRunnerLifecyclePorts;
};

/** The lifecycle log of the runner, and the resources that the process root opened for it. */
export type NodeRunnerLifecyclePorts = {
  logger: HostLifecycleLogger;
  stopImageWorkers: () => Effect.Effect<void, HostError>;
  closeStore: () => Effect.Effect<void, HostOperationErrorAggregate>;
};

/** The runner services and lifetime that the process owns. */
export type NodeRunnerCore = {
  /** Runs the runner operations and the relayed client commands of the server. */
  responder: RunnerLinkResponder;
  /** The browser of the runner. The transports connect its clients and DevTools directly. */
  browserService: BrowserService;
  disconnect(): Effect.Effect<void>;
  /** Waits for the runtimes that `lifecycle.start` starts in the background. */
  awaitRuntimeStartup(): Effect.Effect<void>;
  stop(): Effect.Effect<{ failedSteps: string[]; loggingFailure: string | null }>;
  dispose(): Effect.Effect<void>;
};

/**
 * The runner owns machine operations and reaches server data only through `link.server`.
 */
export const createNodeRunnerCore = (
  link: ServerLinkPort,
  machinePorts: NodeRunnerMachinePorts,
  /** Builds the live sessions and the shared runtimes of the runner from its parts. */
  createLive: NodeRunnerLiveFactory,
  runnerId: string,
  reportFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void>,
): NodeRunnerCore => {
  // Each part of the runner uses the same worktree bases and worktree locations.
  const worktreeBases = createWorktreeBases(machinePorts.paths);
  const machine = {
    ...machinePorts,
    worktreeBases,
    locations: createWorktreeLocations({
      checkouts: machinePorts.store.checkouts,
      bases: worktreeBases,
      git: machinePorts.git,
      filesystem: machinePorts.filesystem,
    }),
  };
  const rolePolicies = createRunnerSessionRolePolicies();
  const liveSessions = lateBound<NodeRunnerLiveDeps>("The runner live sessions are not ready.");
  const worktreeGates = createWorktreeGates();
  // The live sessions come later: `createLive` needs `sessionFacts.inputs`.
  const sessionFacts = createSessionFactRunnerServices(link, () => liveSessions.get().live);
  const liveInputs = createRunnerLiveInputs(
    link,
    rolePolicies,
    sessionFacts.inputs,
    machine.store.checkouts,
  );
  const workspaceTools = createWorkspaceToolRunnerServices(
    link,
    machine,
    runnerId,
    liveInputs.processStartAdmission,
  );
  const runtimeSettings = createRuntimeSettingsRunnerServices(link, machine);
  const browser = createBrowserRunnerServices(link, machine, runnerId, workspaceTools.attachments);
  const mcpBridge = createMcpBridgeRunnerServices({
    link,
    ports: machine.mcpBridge,
    settings: machine,
    runnerId,
    // The live sessions come later: `createLive` needs `mcpBridge.runtimeParts`.
    liveSessions: { list: () => liveSessions.get().adapterRegistry.list() },
    browser: browser.browserService,
    previews: browser.previews,
  });
  const publishHostEvent: ServerLinkPort["publishHostEvent"] = (event) => {
    if (event.channel === "openducktor://agent-session-live-event")
      mcpBridge.observeSession(event.payload);
    link.publishHostEvent(event);
  };
  const live = liveSessions.bind(
    createLive({
      link,
      inputs: { ...liveInputs, publishHostEvent },
      worktreeGates,
      runtimeInputs: runtimeSettings.runtimeInputs,
      machine,
      mcpBridge: mcpBridge.runtimeParts,
      reportFailure,
    }),
  );
  const branchClaims = machine.store.taskBranchClaims;
  const checkoutReads = createCheckoutReads({
    git: machine.git,
    filesystem: machine.filesystem,
    worktreeBases,
    checkouts: machine.store.checkouts,
  });
  const { git: releasingGit, worktreeFiles: releasingWorktreeFiles } = withWorktreeDirectoryRelease(
    {
      git: machine.git,
      filesystem: machine.filesystem,
      worktreeFiles: machine.worktreeFiles,
      adapterRegistry: live.adapterRegistry,
    },
  );
  const worktreeMachine = {
    ...machine,
    git: releasingGit,
    worktreeFiles: releasingWorktreeFiles,
  };
  // Worktree starts, direct merges, the Git panel, merge detection, and background refreshes share
  // one fetch.
  const remoteFetch = createRemoteFetchService(machine.git);
  const worktreeStart = createWorktreeStart({
    git: releasingGit,
    remoteFetch,
    filesystem: machine.filesystem,
    worktreeFiles: releasingWorktreeFiles,
    branchClaims,
    worktreeActions: createWorktreeActionRunner(workspaceTools.terminalService, runnerId),
    locations: machine.locations,
  });
  const workspaceFiles = createWorkspaceFileRunnerServices(link.server, machine, worktreeGates);
  const sessionTools = createSessionToolRunnerServices(
    link,
    machine,
    worktreeStart,
    live,
    reportFailure,
  );
  const git = createGitRunnerServices(
    link.server,
    worktreeMachine,
    checkoutReads,
    runnerId,
    remoteFetch,
  );
  const runtimeQueryReads = createRuntimeQueryReads({
    readModelPreferences: readModelPreferences(runtimeSettings.runtimeInputs.runtimeProfiles),
    publishLive: createLiveSessionPublisher({ publish: link.publishHostEvent }),
    checkouts: machine.store.checkouts,
    checkoutReads,
    worktreeGates,
    runtimeRegistry: live.runtimeRegistry,
    adapters: live.queryAdapters,
    managedWorktrees: {
      filesystem: machine.filesystem,
      worktreeBases,
      worktreeFiles: machine.worktreeFiles,
    },
  });
  const activations = createSubagentActivations({
    readSessionRootRefs: liveInputs.readSessionRootRefs,
    resolveWorkflowRolePolicy: liveInputs.resolveWorkflowRolePolicy,
    ...runtimeSettings.runtimeInputs,
    queries: runtimeQueryReads,
    live: live.live,
    resolveAdapter: live.adapterRegistry.resolveForScope,
  });
  const imports = createSessionImportOperationHandlers(
    live.adapterRegistry,
    activations,
    machine.store.transfers,
  );
  /**
   * A stop phase of the runner. The server calls each phase at its place in the host shutdown. It
   * stops its parts in order, logs each part, goes on after a failed part, and reports each failed
   * part to the server.
   */
  const stopPhase = (steps: HostShutdownStep[]) => () =>
    reportShutdownSteps(steps, machine.lifecycle.logger).pipe(
      Effect.map(({ failedSteps, loggingFailure }) => ({
        failedSteps,
        loggingFailure: loggingFailure?.message ?? null,
      })),
    );
  let runtimesStarted = false;
  const commands = createRunnerCommandRunner({
    runnerId,
    handlers: ownedRunnerCommandHandlers<RelayedRunnerCommandName>()({
      ...createLocalToolRunnerCommandHandlers(link.server, machine),
      ...git.commands,
      ...createSessionAutomationCommandHandlers(live.approval, live.autoResume),
      ...workspaceTools.commands,
      ...runtimeSettings.commands,
      ...createRuntimeHostRunnerCommands(live, mcpBridge.bridge),
      ...browser.commands,
      ...createWorkspaceSessionDraftCommandHandlers(
        createWorkspaceSessionDraftRelease({
          store: createServerWorkspaceSessionReads(link.server),
          terminals: workspaceTools.terminalService,
          browserTabs: browser.browserService,
        }),
        workspaceTools.terminalService,
      ),
      ...workspaceFiles.commands,
      ...sessionTools.commands,
    }),
  });
  // The work that gives results to the server. It stops after Autopilot. A stopped approval
  // policy approves nothing, so a pending request stays for the user.
  const quiesce: HostShutdownStep[] = [
    { label: "workspace file reads", run: workspaceFiles.dispose },
    // Auto-resume and composer predictions stop before the runtimes that they use.
    { label: "usage limit auto-resume", run: () => live.autoResume.dispose() },
    { label: "composer predictions", run: () => live.composerPredictions.dispose() },
    { label: "workflow approval policy", run: () => live.approval.shutdown() },
  ];
  // The other work. It stops after the server stopped the session launches and the work that
  // reads the runner. The runner interrupts each worktree preparation without an outcome, and
  // the preparation rolls back before the terminals stop. The image workers stop before the
  // runtimes, as before the host split. The Git read captures go last, after the server stopped
  // its Git reads.
  const stop: HostShutdownStep[] = [
    { label: "worktree preparations", run: worktreeStart.stopPreparations },
    { label: "image workers", run: machine.lifecycle.stopImageWorkers },
    { label: "usage index", run: runtimeSettings.shutdownUsageIndex },
    { label: "interactive terminals", run: () => workspaceTools.terminalService.dispose() },
    { label: "browser tabs", run: browser.shutdown },
    {
      label: "active agent runtimes",
      run: () =>
        imports
          .disconnect()
          .pipe(Effect.andThen(sessionTools.shutdown()), Effect.andThen(live.stopRuntimes())),
    },
    { label: "MCP host bridge", run: mcpBridge.shutdown },
    { label: "remote Git fetches", run: remoteFetch.stop },
    { label: "Git read captures", run: () => machine.git.releaseReadCaptures() },
  ];
  const transfer = createRunnerTransfers({
    readSessionRootRefs: liveInputs.readSessionRootRefs,
    filesystem: machine.filesystem,
    store: machine.store,
    locations: machine.locations,
    terminals: workspaceTools.terminalService,
    live,
    journal: link.journal,
    actions: createWorktreeActionRunner(workspaceTools.terminalService, runnerId),
    worktreeFiles: machine.worktreeFiles,
    hooks: createWorktreeHooks(machine.localTools.systemCommands, process.platform),
    checkoutReads,
    git: transferGit,
    digest: (data) => createHash("sha256").update(data).digest("hex"),
    files: ({ workspaceId }) =>
      transferFiles(
        machine.browser.configRoot,
        () => machine.workspaceTools.localAttachments.stageDirectory(),
        workspaceId,
      ),
  });
  const operations: OperationHandlers<typeof RUNNER_OPERATIONS> = {
    "transfer.inspect": transfer.inspect,
    "transfer.capture": transfer.capture,
    "transfer.parts": transfer.parts,
    "transfer.prepare": (input, _signal, emit) => runPreparation(emit, transfer.prepare(input)),
    "transfer.ready": transfer.ready,
    "transfer.settle": transfer.settle,
    "runner.ping": () => Effect.succeed(null),
    ...git.operations,
    ...createTaskCleanupOperationHandlers(
      createLocalTaskCleanup({
        gitPort: releasingGit,
        filesystem: machine.filesystem,
        worktreeFiles: releasingWorktreeFiles,
        worktreeHooks: createWorktreeHooks(machine.localTools.systemCommands, process.platform),
        branchClaims,
        locations: machine.locations,
      }),
    ),
    ...createTaskGitOperationHandlers(
      createLocalTaskGit(machine.git, remoteFetch),
      createLocalTaskMergeGit({ gitPort: machine.git, branchClaims, locations: machine.locations }),
    ),
    ...createWorktreeStartOperationHandlers({
      checkoutReads,
      worktreeStart,
      sessionWorktrees: createLocalSessionWorktreeRemoval(worktreeMachine),
    }),
    ...createWorktreeFileOperationHandlers(machine.worktreeFiles),
    ...createRepositoryFileOperationHandlers(machine.repositoryFiles),
    ...createFilesystemOperationHandlers(machine.filesystem),
    ...createLiveOperationHandlers(live, createRunnerWorkStartGuards(), rolePolicies, activations),
    ...imports.operations,
    ...createRolePolicyOperationHandlers(rolePolicies),
    ...createRunnerStoreOperationHandlers(
      machine.store,
      machine.git,
      machine.repositoryFiles,
      worktreeStart.inspectPlacement,
    ),
    ...createRunnerSettingsOperationHandlers({
      runnerSettings: machine.store.runnerSettings,
      commit: runtimeSettings.runnerSettingsCommit,
      worktreeBases,
      usageIndex: runtimeSettings.usageIndex,
      autoResume: live.autoResume,
      composerPredictions: live.composerPredictions,
    }),
    ...createRuntimeOperationHandlers(live),
    ...createRuntimeQueryOperationHandlers(live, runtimeQueryReads),
    ...createWorktreeGateOperationHandlers(worktreeGates),
    ...workspaceTools.operations,
    ...runtimeSettings.operations,
    ...createRuntimeHostOperationHandlers(live),
    ...browser.operations,
    ...sessionTools.operations,
    ...sessionFacts.operations,
    "lifecycle.start": () =>
      Effect.gen(function* () {
        if (runtimesStarted) return;
        // The two settings reads are independent. The rebuild of pending resumes starts when each
        // runtime registers. Claude and Antigravity read the prediction setting when they start,
        // so it loads before them.
        yield* Effect.all([live.autoResume.initialize(), live.composerPredictions.initialize()], {
          concurrency: "unbounded",
          discard: true,
        });
        // The MCP host bridge has independent readiness. A start failure stays visible in the
        // bridge status and blocks only the work that needs the bridge.
        yield* mcpBridge.start();
        // The shared runtimes start once, also when the server starts the host again.
        yield* live.runtimeHost.runtime.initialize();
        runtimesStarted = true;
      }),
    "lifecycle.quiesce": stopPhase(quiesce),
    "lifecycle.stop": stopPhase(stop),
    // The runner store closes after the server applied the session facts of the stopped runtimes
    // and closed the task store, because the server reads the runner store until then.
    "lifecycle.close": stopPhase([{ label: "runner store", run: machine.lifecycle.closeStore }]),
  };
  return {
    disconnect: imports.disconnect,
    awaitRuntimeStartup: live.runtimeHost.runtime.awaitStartup,
    stop: stopPhase([...quiesce, ...stop]),
    responder: {
      ...operationResponder(RUNNER_OPERATIONS, operations, commands.invokeCommand),
      stream: createRunnerResourceStreams({
        transfer: createTransferStream(transfer.resources),
        servePortStream,
        browser: browser.browserService,
        commands,
        openMediaFileStream,
        attachments: workspaceTools.attachments,
        terminals: workspaceTools.terminalService,
      }),
    },
    browserService: browser.browserService,
    // A failed host start ends the runner without the shutdown steps.
    dispose: () => machine.git.releaseReadCaptures(),
  };
};

export const createNodeRunner = (link: ServerLinkPort, input: NodeRunnerInput): NodeRunnerCore =>
  createNodeRunnerCore(
    link,
    createNodeRunnerMachinePorts(input),
    createNodeRunnerLive(input),
    input.runnerId,
    input.reportFailure,
  );
