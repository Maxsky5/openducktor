import type { HostMcpBridgeStatus } from "@openducktor/contracts";
import { Effect } from "effect";
import { createLocalAttachmentAdapter } from "../adapters/attachments/local-attachment-adapter";
import type { McpHostBridgeServer } from "../adapters/mcp/mcp-host-bridge-server";
import type { NodeRunnerBrowserPorts } from "../composition/node/runner/browser-runner-services";
import type { NodeRunnerLifecyclePorts } from "../composition/node/runner/node-runner-machine-ports";
import type { NodeRunnerLocalTools } from "../composition/node/runner/local-tool-runner-commands";
import type { NodeRunnerMcpBridgePorts } from "../composition/node/runner/mcp-bridge-runner-services";
import type { NodeRunnerRuntimeSettingsTools } from "../composition/node/runner/runtime-settings-runner-services";
import type { NodeRunnerSessionToolPorts } from "../composition/node/runner/session-tool-runner-services";
import type { NodeRunnerWorkspaceToolPorts } from "../composition/node/runner/workspace-tool-runner-services";
import { HostOperationError } from "../effect/host-errors";
import { createUserEnvironment } from "../infrastructure/process/user-environment";
import type { TerminalPtyLaunchPlan, TerminalPtyPort } from "../ports/terminal-pty-port";
import type { UsageIndexPort } from "../ports/usage-index-port";
import { createBrowserEngineTestDouble } from "./browser-engine-test-double";
import {
  createRunnerSettingsTestDouble,
  createWorkspaceCheckoutsTestDouble,
} from "./runner-store-test-doubles";
import { createTestRuntimeProfileService } from "./runtime-profile-test-support";
import {
  createClaudeSessionMetadataTestDouble,
  unexpectedEffectCall,
} from "./service-test-doubles";

// The machine ports of a test runner. A call that the test does not give fails the test.

const silentLogger = { info: () => Effect.void, error: () => Effect.void };

/**
 * The browser of a test runner: an engine with no pages. Without `configRoot`, the browser files and
 * the HTML previews use a folder that does not exist, so a write fails.
 */
export const createRunnerBrowserTestDouble = (
  overrides: Partial<NodeRunnerBrowserPorts> = {},
): NodeRunnerBrowserPorts => ({
  engine: createBrowserEngineTestDouble().engine,
  video: undefined,
  automation: { connect: unexpectedEffectCall("browser automation", "connect") },
  configRoot: "/nonexistent/odt-test-runner-config",
  lifecycleLogger: silentLogger,
  ...overrides,
});

/** The lifecycle of a test runner: a silent log, and process resources that stop without work. */
export const createRunnerLifecycleTestDouble = (
  overrides: Partial<NodeRunnerLifecyclePorts> = {},
): NodeRunnerLifecyclePorts => ({
  logger: silentLogger,
  stopImageWorkers: () => Effect.void,
  closeStore: () => Effect.void,
  ...overrides,
});

/** The local tool adapters of a test runner. The PATH of the user environment has no error. */
export const createRunnerLocalToolsTestDouble = (
  overrides: Partial<NodeRunnerLocalTools> = {},
): NodeRunnerLocalTools => ({
  openInTools: {
    canonicalizePath: unexpectedEffectCall("Open In", "canonicalizePath"),
    isDirectory: unexpectedEffectCall("Open In", "isDirectory"),
    isFile: unexpectedEffectCall("Open In", "isFile"),
    discoverOpenInTools: unexpectedEffectCall("Open In", "discoverOpenInTools"),
    openDirectoryInTool: unexpectedEffectCall("Open In", "openDirectoryInTool"),
    openFile: unexpectedEffectCall("Open In", "openFile"),
    openExternalUrl: unexpectedEffectCall("Open In", "openExternalUrl"),
  },
  processInspector: {
    listProcesses: unexpectedEffectCall("process inspector", "listProcesses"),
    inspectProcesses: unexpectedEffectCall("process inspector", "inspectProcesses"),
    stopMode: unexpectedEffectCall("process inspector", "stopMode"),
    stopProcess: unexpectedEffectCall("process inspector", "stopProcess"),
    readStandardInputs: unexpectedEffectCall("process inspector", "readStandardInputs"),
  },
  machineResources: {
    readLoad: unexpectedEffectCall("machine resources", "readLoad"),
    readVolume: unexpectedEffectCall("machine resources", "readVolume"),
    listWslDrives: unexpectedEffectCall("machine resources", "listWslDrives"),
  },
  configDir: { root: "/nonexistent/odt-test-runner-config", scope: "production" },
  // The source checkout of this repository.
  shellProcessIds: () => [],
  systemCommands: {
    resolveCommandPath: unexpectedEffectCall("system commands", "resolveCommandPath"),
    versionCommand: unexpectedEffectCall("system commands", "versionCommand"),
    runCommandAllowFailure: unexpectedEffectCall("system commands", "runCommandAllowFailure"),
  },
  toolDiscovery: {
    discoverTool: unexpectedEffectCall("tool discovery", "discoverTool"),
    resolveToolPath: unexpectedEffectCall("tool discovery", "resolveToolPath"),
    validateToolPath: unexpectedEffectCall("tool discovery", "validateToolPath"),
  },
  userEnvironment: createUserEnvironment(
    { environment: {}, error: null },
    Effect.succeed({ environment: {}, error: null }),
  ),
  ...overrides,
});

/** The status of the MCP host bridge of a test runner. */
export const TEST_RUNNER_MCP_BRIDGE_STATUS: HostMcpBridgeStatus = {
  state: "ready",
  hostUrl: "http://127.0.0.1:1",
  failure: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
  revision: 1,
};

/**
 * The MCP host bridge of a test runner. It listens nowhere and writes no discovery file: it starts
 * and stops without work, and it refuses a runtime connection.
 */
export const createMcpHostBridgeTestDouble = (
  overrides: Partial<McpHostBridgeServer> = {},
): McpHostBridgeServer => ({
  ensureConnection: () =>
    Effect.fail(
      new HostOperationError({
        operation: "test.mcpBridge",
        message: "The test runner has no MCP host bridge.",
      }),
    ),
  ensureExternalDiscoveryReady: () => Effect.void,
  status: () => TEST_RUNNER_MCP_BRIDGE_STATUS,
  close: () => Effect.succeed(null),
  ...overrides,
});

/** The MCP host bridge ports of a test runner, with the bridge test double. */
export const createRunnerMcpBridgeTestDouble = (
  overrides: Partial<NodeRunnerMcpBridgePorts> = {},
): NodeRunnerMcpBridgePorts => ({
  discoveryPath: "/nonexistent/odt-test-runner-config/mcp-bridge.json",
  hostInstanceId: "test-host",
  lifecycleLogger: silentLogger,
  configured: () => createMcpHostBridgeTestDouble(),
  ...overrides,
});

/** A Usage index whose reads and updates fail the test. Its shutdown does nothing. */
export const createUsageIndexTestDouble = (overrides: Partial<UsageIndexPort> = {}) =>
  ({
    beginReadScope: () => {
      throw new Error("A Usage read is not expected in this test.");
    },
    resolveSources: unexpectedEffectCall("Usage index", "resolveSources"),
    setEnabledRuntimes: unexpectedEffectCall("Usage index", "setEnabledRuntimes"),
    shutdown: () => Effect.void,
    ...overrides,
  }) satisfies UsageIndexPort;

/**
 * The runtime settings tools of a test runner: the default test runtime profiles and an empty
 * in-memory runner store.
 */
export const createRunnerRuntimeSettingsTestDouble = (
  overrides: Partial<NodeRunnerRuntimeSettingsTools> = {},
): NodeRunnerRuntimeSettingsTools => ({
  runtimeProfiles: createTestRuntimeProfileService(),
  runnerSettings: createRunnerSettingsTestDouble(createWorkspaceCheckoutsTestDouble()),
  createUsageIndex: () => createUsageIndexTestDouble(),
  runtimeHealth: {
    readVersion: unexpectedEffectCall("runtime health", "readVersion"),
    getRuntimeHealth: unexpectedEffectCall("runtime health", "getRuntimeHealth"),
  },
  readEnv: () => ({}),
  clientVersion: "1.0.0",
  ...overrides,
});

/** The generated image files and the Claude metadata of a test runner. */
export const createRunnerSessionToolsTestDouble = (
  overrides: Partial<NodeRunnerSessionToolPorts> = {},
): NodeRunnerSessionToolPorts => ({
  generatedImageFiles: { read: unexpectedEffectCall("generated image files", "read") },
  claudeSessionMetadata: createClaudeSessionMetadataTestDouble(),
  ...overrides,
});

/**
 * A PTY that starts no process: each command runs `command` after its start and exits with the
 * code that `command` returns. A shell, such as the one that follows a command, stays open.
 */
export const createCommandPtyTestDouble = (
  command: (plan: TerminalPtyLaunchPlan) => Effect.Effect<number>,
): TerminalPtyPort => ({
  start: (plan, handlers) =>
    Effect.sync(() => {
      if (plan.runsCommand || plan.interactiveCommand) {
        Effect.runFork(
          Effect.yieldNow.pipe(
            Effect.andThen(command(plan)),
            Effect.map((exitCode) => handlers.onExit({ exitCode, signal: null })),
          ),
        );
      }
      return {
        hasChildProcesses: () => Effect.succeed(false),
        write: () => Effect.void,
        resize: () => Effect.void,
        pauseOutput: () => Effect.void,
        resumeOutput: () => Effect.void,
        terminate: () => Effect.void,
      };
    }),
});

/**
 * The PTY and the staged files of a test runner. Without `stageDirectory`, a file stage fails the
 * test.
 */
export const createRunnerWorkspaceToolsTestDouble = (
  overrides: Partial<Pick<NodeRunnerWorkspaceToolPorts, "terminalPty" | "queueAttachments">> & {
    stageDirectory?: string;
  } = {},
): NodeRunnerWorkspaceToolPorts => {
  const { stageDirectory, ...ports } = overrides;
  return {
    terminalPty: { start: unexpectedEffectCall("terminal PTY", "start") },
    // A terminal on Windows starts the shell of ComSpec.
    readEnv: () => ({
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ComSpec: process.env.ComSpec,
    }),
    localAttachments: {
      ...createLocalAttachmentAdapter(),
      stageDirectory: () => {
        if (stageDirectory === undefined)
          throw new Error("A staged file is not expected in this test.");
        return stageDirectory;
      },
    },
    queueAttachments: {
      keep: unexpectedEffectCall("queued attachments", "keep"),
      verify: () => Effect.succeed([]),
      materialize: (parts) => Effect.succeed(parts),
      prune: () => Effect.void,
      removeWorkspace: () => Effect.void,
      list: () => Effect.succeed([]),
      sweep: () => Effect.void,
    },
    ...ports,
  };
};
