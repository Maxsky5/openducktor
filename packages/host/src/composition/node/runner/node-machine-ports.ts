import { homedir } from "node:os";
import path from "node:path";
import { createUsageIndexAdapter } from "../../../adapters/usage/usage-index-adapter";
import { resolveUsageSourcesAsync } from "../../../adapters/usage/usage-locations";
import type { UsageIndexPort } from "../../../ports/usage-index-port";
import type { UsageIndexProgress } from "@openducktor/contracts";
import { createGeneratedImageFileAdapter } from "../../../adapters/attachments/generated-image-file-adapter";
import type { GeneratedImageWorkers } from "../../../adapters/attachments/generated-image-worker-client";
import { type GeneratedImageFilePort } from "../../../ports/generated-image-file-port";
import { Effect } from "effect";
import { createLocalAttachmentAdapter } from "../../../adapters/attachments/local-attachment-adapter";
import { createPlaywrightBrowserAutomation } from "../../../adapters/browser/playwright/playwright-browser-automation";
import type { BrowserAutomationPort } from "../../../ports/browser-automation-port";
import type { BrowserEngineError, BrowserEnginePort } from "../../../ports/browser-engine-port";
import {
  type CodexAppServerTransportRegistry,
  createCodexAppServerTransportRegistry,
} from "../../../adapters/codex/codex-app-server-transport-registry";
import { createFilesystemAdapter } from "../../../adapters/filesystem/filesystem-adapter";
import { createWorktreeFileAdapter } from "../../../adapters/filesystem/worktree-file-adapter";
import { createRepositoryFilesAdapter } from "../../../adapters/filesystem/repository-files-adapter";
import type { MachineRepositoryFilesPort } from "../../../ports/repository-files-port";
import { createGitCliAdapter } from "../../../adapters/git/git-cli-adapter";
import { createOpenInToolsAdapter } from "../../../adapters/open-in-tools/open-in-tools-adapter";
import { createRuntimeExecutableProbes } from "../../../adapters/runtimes/runtime-executable-probes";
import { createRuntimeHealthProbe } from "../../../adapters/runtimes/runtime-health-probe";
import { toHostOperationError } from "../../../effect/host-errors";
import { type CodexAppServerPort } from "../../../ports/codex-app-server-port";
import type { CodexSessionHistoryPort } from "../../../ports/codex-session-history-port";
import { type FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import { type LocalAttachmentPort } from "../../../ports/local-attachment-port";
import { type OpenInToolsPort } from "../../../ports/open-in-tools-port";
import type { RuntimeExecutableProbesByKind } from "../../../ports/runtime-executable-probe-port";
import { type RuntimeHealthPort } from "../../../ports/runtime-health-port";
import type { ProcessInspectorPort } from "../../../ports/process-inspector-port";
import { type SystemCommandPort } from "../../../ports/system-command-port";
import { type TerminalPtyPort } from "../../../ports/terminal-pty-port";
import type { ToolDiscoveryPort } from "../../../ports/tool-discovery-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import {
  createNodeCommandTools,
  type CreateNodeHostEnvironmentInput,
  type NodeHostEnvironment,
} from "../shared/node-host-environment";
import {
  createNativeProcessInspector,
  createProcessNativeLoader,
  createWindowsFileRevealer,
  createWindowsShellOpener,
} from "../../../adapters/node/native-process-inspector";

/**
 * The machine adapters of the host process. Only the runner core holds them. The server core
 * reaches the machine through runner operations.
 */
export type NodeMachinePorts = {
  /** Builds the Usage index. It starts its threads with the first Usage read. */
  createUsageIndex: (onProgress: (progress: UsageIndexProgress) => void) => UsageIndexPort;
  codexAppServer: CodexAppServerPort & CodexSessionHistoryPort;
  codexTransportRegistry: CodexAppServerTransportRegistry;
  filesystem: FilesystemPort;
  git: MachineGitPort;
  generatedImageFiles: GeneratedImageFilePort;
  localAttachments: LocalAttachmentPort;
  openInTools: OpenInToolsPort;
  runtimeExecutableProbes: RuntimeExecutableProbesByKind;
  runtimeHealth: RuntimeHealthPort;
  systemCommands: SystemCommandPort;
  toolDiscovery: ToolDiscoveryPort;
  terminalPty: TerminalPtyPort;
  processInspector: ProcessInspectorPort;
  /** The processes of the shell around the host, such as the Electron helpers. */
  shellProcessIds: () => readonly number[];
  browserEngine: BrowserEnginePort;
  browserAutomation: BrowserAutomationPort;
  worktreeFiles: MachineWorktreeFilePort;
  repositoryFiles: MachineRepositoryFilesPort;
};

/** The ports that the runner core reads: the environment and the machine adapters. */
export type NodeHostDefaultPorts = NodeHostEnvironment & NodeMachinePorts;

type CodexAppServer = CodexAppServerPort & CodexSessionHistoryPort;
type CodexAppServerInput =
  | {
      codexAppServer?: undefined;
      codexAppServerTransportRegistry?: CodexAppServerTransportRegistry;
    }
  | {
      codexAppServer: CodexAppServer & CodexAppServerTransportRegistry;
      codexAppServerTransportRegistry?: undefined;
    }
  | {
      codexAppServer: CodexAppServer;
      codexAppServerTransportRegistry: CodexAppServerTransportRegistry;
    };

type BrowserEngineFactory = (input: {
  configRoot: string;
}) => Effect.Effect<BrowserEnginePort, BrowserEngineError>;

export type CreateNodeHostDefaultPortsInput = CodexAppServerInput &
  CreateNodeHostEnvironmentInput & {
    terminalPty: TerminalPtyPort;
    /** The directory that holds the native process module of this platform. */
    processNativeDirectory: string;
    /** Creates the browser engine of the shell. It gets the config root for its browser data. */
    browserEngine: BrowserEngineFactory;
  } & Partial<{
    clientVersion: string;
    filesystem: FilesystemPort;
    git: MachineGitPort;
    generatedImageFiles: GeneratedImageFilePort;
    localAttachments: LocalAttachmentPort;
    openInTools: OpenInToolsPort;
    processInspector: ProcessInspectorPort;
    /** The processes of the shell around the host. The Processes view never shows them. */
    shellProcessIds: () => readonly number[];
    runtimeExecutableProbes: RuntimeExecutableProbesByKind;
    runtimeHealth: RuntimeHealthPort;
    worktreeFiles: MachineWorktreeFilePort;
    repositoryFiles: MachineRepositoryFilesPort;
  }>;

/**
 * Creates the machine adapters of the host process. The process root gives them only to the runner
 * core.
 */
export const createNodeMachinePorts = (
  input: CreateNodeHostDefaultPortsInput,
  { configDir, readEnv }: NodeHostEnvironment,
  imageWorkers: GeneratedImageWorkers,
) =>
  Effect.gen(function* () {
    const ports = yield* Effect.try({
      try: () => {
        const { systemCommands, toolDiscovery } = createNodeCommandTools(input, readEnv);
        const processNative = createProcessNativeLoader(input.processNativeDirectory);
        const runtimeExecutableProbeInput: Parameters<typeof createRuntimeExecutableProbes>[0] = {
          readEnv,
        };
        if (input.clientVersion) {
          runtimeExecutableProbeInput.clientVersion = input.clientVersion;
        }
        const runtimeExecutableProbes =
          input.runtimeExecutableProbes ??
          createRuntimeExecutableProbes(runtimeExecutableProbeInput);
        const runtimeHealth =
          input.runtimeHealth ??
          createRuntimeHealthProbe(systemCommands, toolDiscovery, runtimeExecutableProbes);
        const defaultCodexAppServer = createCodexAppServerTransportRegistry();
        const codexAppServer = input.codexAppServer ?? defaultCodexAppServer;
        const codexTransportRegistry =
          input.codexAppServerTransportRegistry ?? input.codexAppServer ?? defaultCodexAppServer;
        const machine: Omit<NodeMachinePorts, "browserEngine"> = {
          createUsageIndex: (onProgress: (progress: UsageIndexProgress) => void) =>
            createUsageIndexAdapter({
              indexPath: path.join(configDir.root, "usage-index.sqlite"),
              // The history folders come from the environment of the login shell at each read.
              resolveSources: (profiles) =>
                readEnv.pipe(
                  Effect.flatMap((env) =>
                    Effect.promise(() => resolveUsageSourcesAsync(env, homedir(), profiles)),
                  ),
                ),
              onProgress,
            }),
          codexAppServer,
          codexTransportRegistry,
          filesystem: input.filesystem ?? createFilesystemAdapter(),
          git:
            input.git ??
            createGitCliAdapter({
              readEnv,
              resolveCommand: () =>
                toolDiscovery.resolveToolPath("git").pipe(
                  Effect.mapError((cause) =>
                    toHostOperationError(cause, "git.resolveCommand", {
                      toolId: "git",
                    }),
                  ),
                ),
            }),
          generatedImageFiles:
            input.generatedImageFiles ?? createGeneratedImageFileAdapter(imageWorkers),
          localAttachments: input.localAttachments ?? createLocalAttachmentAdapter(configDir.root),
          openInTools:
            input.openInTools ??
            createOpenInToolsAdapter({
              systemCommands,
              shellOpenOnWindows: createWindowsShellOpener(processNative),
              revealOnWindows: createWindowsFileRevealer(processNative),
            }),
          runtimeExecutableProbes,
          runtimeHealth,
          systemCommands,
          toolDiscovery,
          terminalPty: input.terminalPty,
          processInspector: input.processInspector ?? createNativeProcessInspector(processNative),
          shellProcessIds: input.shellProcessIds ?? (() => []),
          browserAutomation: createPlaywrightBrowserAutomation(),
          worktreeFiles: input.worktreeFiles ?? createWorktreeFileAdapter(),
          repositoryFiles: input.repositoryFiles ?? createRepositoryFilesAdapter(),
        };
        return machine;
      },
      catch: (cause) => cause,
    });
    const browserEngine = yield* input.browserEngine({ configRoot: configDir.root });
    return { ...ports, browserEngine };
  });
