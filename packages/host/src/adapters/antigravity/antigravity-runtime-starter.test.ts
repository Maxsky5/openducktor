import { unexpectedRoutineApprovals } from "../../application/routines/test-support/routine-approvals-stub";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  AgentSessionLiveRegistration,
  type AgentSessionLiveAdapterPort,
} from "../../ports/agent-session-live-adapter-port";
import type { RuntimeLiveSessionLifecyclePort } from "../../ports/runtime-live-session-lifecycle-port";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import { createTestRuntimeProfileService } from "../../test-support/runtime-profile-test-support";
import { createAntigravityLiveSessionAdapterPreparer } from "../agent-sessions/antigravity-live-session-adapter";
import { createAntigravityRuntimeStarter } from "./antigravity-runtime-starter";
import { AntigravityRuntimeSessions } from "./antigravity-runtime-sessions";
import { createWorkflowsMcpReadiness } from "../../application/mcp/workflows/workflows-mcp-readiness";

// A fake `agy acp`. Its script answers `initialize` as FAKE_AGY_INITIALIZE says and exits at
// `session/new`. The shell then closes the stdout pipe and keeps running. For `agy models`, it
// prints one model and exits.
const FAKE_AGY_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const recordEnv = (name) => {
  if (process.env.FAKE_AGY_ENV_DIR)
    fs.writeFileSync(
      path.join(process.env.FAKE_AGY_ENV_DIR, name + ".json"),
      JSON.stringify({
        tokenStorage: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
        workspace: process.env.ODT_WORKSPACE_ID,
      }),
    );
};
if (process.argv[2] === "models") {
  recordEnv("models");
  process.stdout.write("gemini-3.8-flash-high\\tGemini 3.8 Flash (High)\\n");
  process.exit(0);
}
recordEnv("acp");
const mode = process.env.FAKE_AGY_INITIALIZE;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\\n")) >= 0) {
    const request = JSON.parse(buffer.slice(0, newline));
    buffer = buffer.slice(newline + 1);
    if (request.method === "initialize" && mode === "auth") {
      send({ id: request.id, error: { code: -32000, message: "Authentication required" } });
    } else if (request.method === "initialize") {
      if (process.env.FAKE_AGY_CAPABILITIES_FILE)
        require("node:fs").writeFileSync(
          process.env.FAKE_AGY_CAPABILITIES_FILE,
          JSON.stringify(request.params.clientCapabilities),
        );
      send({ id: request.id, result: {
        protocolVersion: mode === "v2" ? 2 : 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { list: {}, close: {}, fork: {} },
          _meta: { antigravity: { systemPrompt: { append: true } } },
        },
        agentInfo: { name: "Antigravity ACP Server", version: "1.5.14" },
      } });
    } else if (request.method === "session/new") {
      process.exit(0);
    }
  }
});
`;

let fixtureDirectory = "";
let fakeAgyPath = "";
beforeAll(() => {
  fixtureDirectory = mkdtempSync(join(tmpdir(), "openducktor-fake-agy-"));
  fakeAgyPath = join(fixtureDirectory, "agy");
  writeFileSync(join(fixtureDirectory, "fake-agy.js"), FAKE_AGY_SCRIPT);
  writeFileSync(
    fakeAgyPath,
    [
      "#!/bin/sh",
      'if [ "$1" = "models" ]; then',
      `  exec "${process.execPath}" "${join(fixtureDirectory, "fake-agy.js")}" "$@"`,
      "fi",
      `"${process.execPath}" "${join(fixtureDirectory, "fake-agy.js")}" "$@"`,
      "exec 1>&-",
      "exec sleep 30",
      "",
    ].join("\n"),
  );
  chmodSync(fakeAgyPath, 0o755);
});
afterAll(() => rmSync(fixtureDirectory, { recursive: true, force: true }));

const toolDiscovery: ToolDiscoveryPort = {
  discoverTool: () => Effect.die(new Error("Unexpected tool discovery.")),
  resolveToolPath: () => Effect.die(new Error("Unexpected tool discovery.")),
  validateToolPath: (_toolId, executablePath) =>
    Effect.succeed({
      displayLabel: "Saved path",
      path: executablePath,
      sourceCategory: "provided_path",
    }),
};

const createStarter = (
  initialize: "v1" | "v2" | "auth",
  { composerPredictions = false, capabilitiesFile = "", envDirectory = "" } = {},
) => {
  const released: string[] = [];
  const registered: AgentSessionLiveAdapterPort[] = [];
  const liveSessionLifecycle: RuntimeLiveSessionLifecyclePort = {
    registerRuntimeAdapter: (adapter) => Effect.sync(() => void registered.push(adapter)),
    releaseRuntime: (runtimeId) =>
      Effect.sync(() => {
        released.push(runtimeId);
        return [];
      }),
    createRuntimeRegistration: (binding) =>
      new AgentSessionLiveRegistration(binding, (mutation) =>
        Effect.map(mutation, ({ value }) => value),
      ),
  };
  const readEnv = () => ({
    ...process.env,
    FAKE_AGY_INITIALIZE: initialize,
    FAKE_AGY_CAPABILITIES_FILE: capabilitiesFile,
    FAKE_AGY_ENV_DIR: envDirectory,
  });
  const starter = createAntigravityRuntimeStarter({
    toolDiscovery,
    liveSessionLifecycle,
    runtimeProfileService: createTestRuntimeProfileService({ readEnv }),
    prepareLiveSessionAdapter: createAntigravityLiveSessionAdapterPreparer({
      liveSessionLifecycle,
      resolveSessionMode: () => Effect.succeed("auto"),
      resolveMcpServerConfig: () =>
        Effect.succeed({
          environment: {
            ODT_WORKSPACE_ID: "workspace-1",
            ODT_HOST_URL: "http://127.0.0.1:1",
            ODT_HOST_TOKEN: "token",
            ODT_FORBID_WORKSPACE_ID_INPUT: "true",
            ODT_ALLOWED_TOOLS: "",
            ODT_RUNTIME_KIND: "antigravity",
          },
        }),
      resolveWorkflowRolePolicy: () => ({ tools: [], readOnly: false }),
      workflowsReadiness: createWorkflowsMcpReadiness(),
      routineApprovals: unexpectedRoutineApprovals,
      directoriesMatch: (left, right) => Effect.succeed(left === right),
      attachmentStageDirectory: fixtureDirectory,
      createFileSearch: () => ({
        prewarm: () => undefined,
        release: () => undefined,
        search: async () => [],
        dispose: () => undefined,
      }),
      readEnv,
      runtimeSessions: new AntigravityRuntimeSessions(),
    }),
    launchDirectory: fixtureDirectory,
    readEnv,
    composerPredictionsEnabled: () => composerPredictions,
    runtimeId: () => "runtime-1",
  });
  const exits: string[] = [];
  const { promise: exited, resolve: notifyExit } = Promise.withResolvers<void>();
  const cleanups: Array<Effect.Effect<void, unknown>> = [];
  const start = starter.startRuntime({
    runtimeKind: "antigravity",
    profile: {
      id: "antigravity",
      runtimeKind: "antigravity",
      name: "Antigravity",
      enabled: true,
      executablePath: fakeAgyPath,
      loginFolder: null,
      arguments: [],
      environment: [],
    },
    descriptor: structuredClone(RUNTIME_DESCRIPTORS_BY_KIND.antigravity),
    // The host owns the cleanup of a start, also when the start fails.
    ownCleanup: (cleanup) => void cleanups.push(cleanup),
    onRuntimeExit: (message) => {
      exits.push(message);
      notifyExit();
    },
    onRuntimeCleanupFailed: (message) => {
      throw new Error(`Unexpected cleanup failure: ${message}`);
    },
  });
  const runCleanups = () =>
    Effect.runPromise(Effect.forEach(cleanups, (cleanup) => Effect.ignore(cleanup)));
  return { start, released, registered, exits, exited, runCleanups };
};

// The fake executable is a POSIX shell script.
const describeOnPosix = process.platform === "win32" ? describe.skip : describe;

describeOnPosix("createAntigravityRuntimeStarter", () => {
  test("reports a closed ACP connection of a running process and cleans up", async () => {
    const { start, released, registered, exits, exited, runCleanups } = createStarter("v1");
    let failure: Error;
    try {
      const handle = await Effect.runPromise(start);
      expect(handle.antigravitySessionFork).toBe(true);
      const adapter = registered[0];
      if (!adapter) throw new Error("Expected a session adapter.");
      failure = await Effect.runPromise(
        Effect.flip(
          adapter.startSession({
            runnerId: TEST_RUNNER_ID,
            workspaceId: "workspace-1",
            runtimeKind: "antigravity",
            workingDirectory: "/repo/worktree",
            sessionScope: { kind: "repository", workspaceId: "workspace-1" },
            systemPrompt: "Help.",
          }),
        ),
      );
      await exited;
      await Effect.runPromise(handle.stop());
    } finally {
      await runCleanups();
    }

    expect(failure.message).toContain("ACP connection closed");
    expect(exits).toEqual([
      "Antigravity closed its ACP connection. Restart the runtime to continue.",
    ]);
    expect(released).toEqual(["runtime-1"]);
  });

  test.each([
    { composerPredictions: true, promptSuggestions: {} },
    { composerPredictions: false, promptSuggestions: undefined },
  ])(
    "advertises prompt suggestions only with composer predictions on ($composerPredictions)",
    async ({ composerPredictions, promptSuggestions }) => {
      const capabilitiesFile = join(fixtureDirectory, `capabilities-${composerPredictions}.json`);
      const { start, runCleanups } = createStarter("v1", { composerPredictions, capabilitiesFile });
      try {
        const handle = await Effect.runPromise(start);
        await Effect.runPromise(handle.stop());
      } finally {
        await runCleanups();
      }

      const capabilities = JSON.parse(readFileSync(capabilitiesFile, "utf8"));
      expect(capabilities.session.cursors).toEqual({});
      expect(capabilities.session.promptSuggestions).toEqual(promptSuggestions);
    },
  );

  test("forces file token storage for the ACP process and the model catalog", async () => {
    const envDirectory = mkdtempSync(join(fixtureDirectory, "env-"));
    const { start, registered, runCleanups } = createStarter("v1", { envDirectory });
    try {
      const handle = await Effect.runPromise(start);
      const adapter = registered[0];
      if (!adapter) throw new Error("Expected a session adapter.");
      const { models } = await Effect.runPromise(
        adapter.queries.loadRuntimeCatalog({
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-1",
          runtimeKind: "antigravity",
          workingDirectory: fixtureDirectory,
        }),
      );
      await Effect.runPromise(handle.stop());

      const recordedEnv = (name: string) =>
        JSON.parse(readFileSync(join(envDirectory, `${name}.json`), "utf8"));
      expect(recordedEnv("acp")).toEqual({ tokenStorage: "1" });
      expect(recordedEnv("models")).toEqual({ tokenStorage: "1" });
      expect(models).toMatchObject({
        status: "available",
        catalog: { models: [{ modelId: "gemini-3.8-flash-high" }] },
      });
    } finally {
      await runCleanups();
    }
  });

  test("refuses a runtime that answers with another ACP version", async () => {
    const { start, runCleanups } = createStarter("v2");

    const failure = await Effect.runPromise(Effect.flip(start)).finally(runCleanups);

    expect(failure.message).toContain(
      "Antigravity answered with ACP protocol version 2, and OpenDucktor needs version 1.",
    );
  });

  test("tells the user to sign in when initialize needs authentication", async () => {
    const { start, runCleanups } = createStarter("auth");

    const failure = await Effect.runPromise(Effect.flip(start)).finally(runCleanups);

    expect(failure.message).toContain("Antigravity needs a sign-in.");
    expect(failure.message).toContain("run `agy` in a terminal");
  });
});
