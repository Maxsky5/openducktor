import { expect, test } from "bun:test";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RunnerSummary,
} from "@openducktor/contracts";
import { testRunnersList } from "../test-support/runner-fixture";
import {
  createHostMcpBridgeStatusFixture,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
} from "../test-support/shared-test-fixtures";
import type { RunnerRuntimeStatus } from "../types/session-slices";
import { collectRunnerProblems } from "./runner-problems";

const healthy = createHostRuntimeStatusContextValue();
const failedOpencode = createHostRuntimeStatusFixture({ kind: "opencode", state: "error" });
const failedCodex = createHostRuntimeStatusFixture({ kind: "codex", state: "error" });

const cases: [string, RunnerSummary["status"], RunnerRuntimeStatus, string | undefined][] = [
  ["healthy", "online", healthy, undefined],
  ["offline", "offline", healthy, "Offline"],
  ["recovering", "recovering", healthy, "Recovering"],
  ["revoked on purpose", "revoked", healthy, undefined],
  [
    "one failed runtime",
    "online",
    createHostRuntimeStatusContextValue({ statusByKind: { opencode: failedOpencode } }),
    "1 runtime error",
  ],
  [
    "two failed runtimes",
    "online",
    createHostRuntimeStatusContextValue({
      statusByKind: { opencode: failedOpencode, codex: failedCodex },
    }),
    "2 runtime errors",
  ],
  [
    "unreadable status",
    "online",
    createHostRuntimeStatusContextValue({ readError: "Timed out." }),
    "Runtime status unavailable",
  ],
  [
    "failed MCP bridge",
    "online",
    {
      ...healthy,
      snapshot: {
        ...healthy.snapshot!,
        mcpBridge: createHostMcpBridgeStatusFixture({ state: "failed", failure: "Port in use." }),
      },
    },
    "MCP bridge error",
  ],
  [
    "first read",
    "online",
    { ...healthy, snapshot: null, statusByKind: {}, isLoading: true },
    undefined,
  ],
];

test.each(cases)(
  "a runner with this state gives its problem: %s",
  (_, status, runtimeStatus, text) => {
    const runner = { ...testRunnersList().runners[0]!, status };
    const problems = collectRunnerProblems({
      runners: [runner],
      forRunner: () => runtimeStatus,
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
    });
    expect(problems.get(runner.runnerId)?.label).toBe(text);
  },
);
