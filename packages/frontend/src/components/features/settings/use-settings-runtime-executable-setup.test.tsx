import {
  seedTestRunner,
  TEST_RUNNER_ID,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, mock, test } from "bun:test";
import {
  type AgentRuntimes,
  DEFAULT_AGENT_RUNTIMES,
  knownRuntimeKindValues,
  type RuntimeExecutableCheck,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryProvider } from "@/test-utils/query-provider";
import { runtimeExecutableQueryOptions } from "@openducktor/frontend-core/queries/runtime";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { useSettingsRuntimeExecutableSetup } from "./use-settings-runtime-executable-setup";

const runtimes: AgentRuntimes = {
  ...DEFAULT_AGENT_RUNTIMES,
  opencode: {
    defaults: { rules: [] },
    roleOverrides: {},
    enabled: true,
    executablePath: "/tools/opencode",
  },
};

const createHarness = (runtimeExecutablesCheck: HostClient["runtimeExecutablesCheck"]) => {
  const connection = createTestClientConnection({ client: { runtimeExecutablesCheck } });
  const { queryClient } = connection;
  seedTestRunner(queryClient);
  for (const kind of knownRuntimeKindValues) {
    const path = runtimes[kind].executablePath;
    queryClient.setQueryData(runtimeExecutableQueryOptions(TEST_RUNNER_ID, kind, path).queryKey, {
      kind,
      path,
      ok: true,
      version: "1.0.0",
      error: null,
    });
  }
  const appliedRuntimes: AgentRuntimes[] = [];
  const applyUpdate = (updater: (current: AgentRuntimes) => AgentRuntimes): void => {
    appliedRuntimes.push(updater(appliedRuntimes.at(-1) ?? runtimes));
  };
  const wrapper = ({ children }: React.PropsWithChildren): React.ReactElement => (
    <QueryProvider connection={connection}>{children}</QueryProvider>
  );
  const harness = createHookHarness(
    ({ open }: { open: boolean }) => {
      const setup = useSettingsRuntimeExecutableSetup({ open, runtimes });
      return {
        ...setup,
        checkAgain: () => setup.checkAgain(applyUpdate),
      };
    },
    { open: true },
    { wrapper },
  );
  return { ...harness, appliedRuntimes, applyUpdate, queryClient };
};

const discoveredRuntimes = (prefix: string): RuntimeExecutableCheck => ({
  runtimes: knownRuntimeKindValues.map((kind) => ({
    kind,
    path: `/${prefix}/${kind}`,
    ok: true,
    version: "2.0.0",
    error: null,
  })),
});

describe("useSettingsRuntimeExecutableSetup", () => {
  test("keeps a rediscovery error until a successful retry replaces the paths", async () => {
    const failed = Promise.withResolvers<RuntimeExecutableCheck>();
    const succeeded = Promise.withResolvers<RuntimeExecutableCheck>();
    let attempts = 0;
    const harness = createHarness(
      mock(async (input) => {
        if (input.mode !== "discover") throw new Error("Expected runtime discovery");
        attempts += 1;
        return attempts === 1 ? failed.promise : succeeded.promise;
      }),
    );

    try {
      await harness.mount();
      let request = Promise.resolve();
      await harness.run((state) => {
        request = state.checkAgain();
      });
      await harness.run(() => failed.reject(new Error("Runtime rediscovery failed")));
      await request;
      await harness.waitFor((state) => state.discoveryError === "Runtime rediscovery failed");
      expect(harness.getLatest().error).toBeNull();

      await harness.run((state) => {
        request = state.checkAgain();
      });
      expect(harness.getLatest().discoveryError).toBe("Runtime rediscovery failed");
      await harness.run(() => succeeded.resolve(discoveredRuntimes("new")));
      await request;
      await harness.waitFor((state) => state.discoveryError === null);

      expect(harness.appliedRuntimes.at(-1)?.opencode.executablePath).toBe("/new/opencode");
    } finally {
      await harness.unmount();
    }
  });

  test("preserves executable paths edited while rediscovery is pending", async () => {
    const discovery = Promise.withResolvers<RuntimeExecutableCheck>();
    const harness = createHarness(mock(async () => discovery.promise));

    try {
      await harness.mount();
      let request = Promise.resolve();
      await harness.run((state) => {
        request = state.checkAgain();
      });
      await harness.waitFor((state) => state.isCheckingDiscovery);

      harness.applyUpdate((current) => ({
        ...current,
        opencode: { ...current.opencode, executablePath: "/typed/opencode" },
      }));
      await harness.run(() => discovery.resolve(discoveredRuntimes("discovered")));
      await request;

      expect(harness.appliedRuntimes.at(-1)?.opencode.executablePath).toBe("/typed/opencode");
      expect(harness.appliedRuntimes.at(-1)?.codex.executablePath).toBe("/discovered/codex");
    } finally {
      await harness.unmount();
    }
  });

  test("replaces cached exact-path validation with a fresh discovery result", async () => {
    const harness = createHarness(
      mock(async (input) => {
        if (input.mode !== "discover") throw new Error("Expected runtime discovery");
        return {
          runtimes: knownRuntimeKindValues.map((kind) => ({
            kind,
            path: runtimes[kind].executablePath,
            ok: true,
            version: "2.0.0",
            error: null,
          })),
        };
      }),
    );
    harness.queryClient.setQueryData(
      runtimeExecutableQueryOptions(TEST_RUNNER_ID, "opencode", runtimes.opencode.executablePath)
        .queryKey,
      {
        kind: "opencode",
        path: runtimes.opencode.executablePath,
        ok: false,
        version: null,
        error: "OpenCode executable is invalid.",
      },
    );

    try {
      await harness.mount();
      await harness.waitFor(
        (state) => state.validation.results.find((row) => row.kind === "opencode")?.ok === false,
      );
      await harness.run((state) => state.checkAgain());

      await harness.waitFor(
        (state) => state.validation.results.find((row) => row.kind === "opencode")?.ok === true,
      );
    } finally {
      await harness.unmount();
    }
  });

  test("ignores a rediscovery success from a closed Settings visit", async () => {
    const stale = Promise.withResolvers<RuntimeExecutableCheck>();
    const harness = createHarness(mock(async () => stale.promise));

    try {
      await harness.mount();
      let request = Promise.resolve();
      await harness.run((state) => {
        request = state.checkAgain();
      });
      await harness.waitFor((state) => state.isCheckingDiscovery);
      await harness.update({ open: false });
      await harness.update({ open: true });
      await harness.run(() => stale.resolve(discoveredRuntimes("stale")));
      await request;

      expect(harness.appliedRuntimes).toHaveLength(0);
      expect(harness.getLatest().discoveryError).toBeNull();
      expect(harness.getLatest().isCheckingDiscovery).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("joins the active discovery when Settings closes and reopens", async () => {
    const discovery = Promise.withResolvers<RuntimeExecutableCheck>();
    const runtimeCheck = mock(async () => discovery.promise);
    const harness = createHarness(runtimeCheck);

    try {
      await harness.mount();
      let firstRequest = Promise.resolve();
      await harness.run((state) => {
        firstRequest = state.checkAgain();
      });
      await harness.waitFor((state) => state.isCheckingDiscovery);

      await harness.update({ open: false });
      await harness.update({ open: true });
      let secondRequest = Promise.resolve();
      await harness.run((state) => {
        secondRequest = state.checkAgain();
      });

      expect(runtimeCheck).toHaveBeenCalledTimes(1);
      await harness.run(() => discovery.resolve(discoveredRuntimes("shared")));
      await Promise.all([firstRequest, secondRequest]);

      expect(harness.appliedRuntimes.at(-1)?.opencode.executablePath).toBe("/shared/opencode");
    } finally {
      await harness.unmount();
    }
  });

  test("ignores a rediscovery failure from a closed Settings visit", async () => {
    const stale = Promise.withResolvers<RuntimeExecutableCheck>();
    const harness = createHarness(mock(async () => stale.promise));

    try {
      await harness.mount();
      let request = Promise.resolve();
      await harness.run((state) => {
        request = state.checkAgain();
      });
      await harness.waitFor((state) => state.isCheckingDiscovery);
      await harness.update({ open: false });
      await harness.update({ open: true });
      await harness.run(() => stale.reject(new Error("Stale runtime discovery failed")));
      await request;

      expect(harness.getLatest().discoveryError).toBeNull();
      expect(harness.getLatest().error).toBeNull();
      expect(harness.getLatest().isCheckingDiscovery).toBe(false);
    } finally {
      await harness.unmount();
    }
  });
});
