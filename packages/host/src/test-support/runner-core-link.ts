import { createRunnerSessionJournal } from "../infrastructure/runner-link/runner-session-journal";
import { Effect } from "effect";
import {
  createRunnerBrowserTestDouble,
  createRunnerLifecycleTestDouble,
  createRunnerLocalToolsTestDouble,
  createRunnerMcpBridgeTestDouble,
  createRunnerRuntimeSettingsTestDouble,
  createRunnerSessionToolsTestDouble,
  createRunnerWorkspaceToolsTestDouble,
} from "./runner-machine-test-ports";
import { createFilesystemAdapter } from "../adapters/filesystem/filesystem-adapter";
import { createRepositoryFilesAdapter } from "../adapters/filesystem/repository-files-adapter";
import { createWorktreeFileAdapter } from "../adapters/filesystem/worktree-file-adapter";
import {
  createNodeRunnerCore,
  type NodeRunnerCore,
  type NodeRunnerLiveDeps,
  type NodeRunnerLiveInputs,
  type NodeRunnerMachinePorts,
} from "../composition/node/runner/create-node-runner-core";
import { RUNNER_CAPABILITIES, SERVER_REQUESTS } from "@openducktor/contracts/runner-link";
import { openEmbeddedRunnerLink } from "../composition/node/shared/embedded-runner-link";
import type { RunnerLinkServerSide } from "../ports/runner-link-channel-port";
import {
  operationResponder,
  refuseUnknownCommand,
  type OperationHandlers,
} from "../interface/runner-link/runner-link-operations";
import type { RunnerLinkPort } from "../ports/runner-port";
import type { ServerLinkPort } from "../ports/server-request-port";
import { createGitPortTestDouble, unexpectedEffectCall } from "./service-test-doubles";
import { createMachinePathsTestDouble } from "./worktree-bases";
import { TEST_RUNNER_ID } from "./runner-id";
import { createRunnerStoreTestPorts } from "./runner-store-test-doubles";
import { ignoreSessionFacts, unservedServerRequests } from "./runner-link-stubs";
import { createAgentSessionLiveStateService } from "../application/agent-sessions/agent-session-live-state-service";
import { createLiveSessionAdapterRegistry } from "../adapters/agent-sessions/live-session-adapter-registry";
import { createInMemoryProcessStartAdmission } from "./in-memory-process-start-admission";
import { unbatchedPublications } from "./live-publication-test-double";
import { testRunnerLiveDeps } from "./runner-live-deps";

type ServerRequestHandlers = OperationHandlers<typeof SERVER_REQUESTS>;

/**
 * The link of a test runner core: the runner port, the command relay, and the journal of the
 * server end, the server port and the host events of the runner end, and the close of the link.
 */
export type RunnerCoreLink = Pick<
  RunnerLinkPort,
  "runner" | "relayCommand" | "awaitJournalApplied" | "exchange"
> &
  Pick<ServerLinkPort, "server" | "publishHostEvent"> & {
    capabilities: ReadonlySet<string>;
    close(): void;
  };

/**
 * The live sessions of a test runner core that gets none: an empty live state, whose session
 * profile lookup fails.
 */
const emptyRunnerLiveDeps = (inputs: NodeRunnerLiveInputs): NodeRunnerLiveDeps =>
  testRunnerLiveDeps({
    live: createAgentSessionLiveStateService({
      readModelPreferences: (_, id) => Effect.succeed({ name: id }),
      processStartAdmission: createInMemoryProcessStartAdmission(),
      batchPublications: unbatchedPublications,
      runtimeAdmission: { admit: (_profileId, effect) => effect },
      adapterRegistry: createLiveSessionAdapterRegistry(),
      faultLog: () => Effect.void,
      publish: () => {},
      readSessionRootRefs: inputs.readSessionRootRefs,
      primeRolePolicies: inputs.primeRolePolicies,
    }),
    resolveSessionProfileId: unexpectedEffectCall("runner", "resolveSessionProfileId"),
  });

/**
 * Opens an embedded runner link to a runner core with the given machine ports. The other machine
 * ports are the real file adapters, a Git port that fails each call, path checks that fail each
 * call, and an empty in-memory runner store. A `live.*` operation needs `live`, which builds the live
 * sessions from the live inputs of the core. A server request needs its handler in
 * `serverRequests`. `hostEvents` gets the host events of the runner and the boundaries of their
 * batches.
 */
export const openRunnerCoreLink = async (
  machine: Partial<NodeRunnerMachinePorts>,
  live: (inputs: NodeRunnerLiveInputs) => NodeRunnerLiveDeps = emptyRunnerLiveDeps,
  serverRequests: Partial<ServerRequestHandlers> = {},
  hostEvents: Partial<Pick<RunnerLinkServerSide, "onHostEvent" | "onHostEventBatch">> = {},
): Promise<RunnerCoreLink> => {
  let core: NodeRunnerCore | null = null;
  const serverSide: RunnerLinkServerSide = {
    responder: operationResponder(
      SERVER_REQUESTS,
      { ...unservedServerRequests(), ...serverRequests },
      refuseUnknownCommand,
    ),
    onHostEvent: () => {},
    onHostEventBatch: () => {},
    ...hostEvents,
    applySessionFact: ignoreSessionFacts,
  };
  const link = await openEmbeddedRunnerLink({
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    recovery: {
      admission: { runnerId: TEST_RUNNER_ID, serverId: crypto.randomUUID(), appliedCursor: 0 },
      durable: createRunnerSessionJournal({
        lastCursor: () => Effect.succeed(0),
        readAfter: () => Effect.succeed({ lastCursor: 0, rows: [] }),
        prune: () => Effect.void,
        append: unexpectedEffectCall("runner", "appendSessionFact"),
      }),
      readCommitted: () => Effect.succeed(0),
    },
    runnerSide: () => {
      if (core === null) throw new Error("The runner core is not ready.");
      return core.responder;
    },
    serverSide: () => serverSide,
    reportFailure: (cause) => {
      throw cause;
    },
  });
  core = createNodeRunnerCore(
    link.runnerEnd,
    {
      git: createGitPortTestDouble({}),
      worktreeFiles: createWorktreeFileAdapter(),
      repositoryFiles: createRepositoryFilesAdapter(),
      filesystem: createFilesystemAdapter(),
      paths: createMachinePathsTestDouble(),
      localTools: createRunnerLocalToolsTestDouble(),
      store: createRunnerStoreTestPorts(),
      workspaceTools: createRunnerWorkspaceToolsTestDouble(),
      runtimeSettings: createRunnerRuntimeSettingsTestDouble(),
      browser: createRunnerBrowserTestDouble(),
      sessionTools: createRunnerSessionToolsTestDouble(),
      mcpBridge: createRunnerMcpBridgeTestDouble(),
      lifecycle: createRunnerLifecycleTestDouble(),
      ...machine,
    },
    ({ inputs }) => live(inputs),
    TEST_RUNNER_ID,
    // A background failure of the runner fails the test.
    (failure) => Effect.die(failure),
  );
  await link.startJournal();
  const { runner, relayCommand, awaitJournalApplied } = link.serverEnd;
  const { server, publishHostEvent } = link.runnerEnd;
  return {
    exchange: link.serverEnd.exchange,
    capabilities: new Set(RUNNER_CAPABILITIES),
    runner,
    relayCommand,
    awaitJournalApplied,
    server,
    publishHostEvent,
    close: link.close,
  };
};
