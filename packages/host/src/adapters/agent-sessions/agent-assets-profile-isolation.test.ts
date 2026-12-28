import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeInstanceSummary,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  CodexAppServerAdapter,
  type CodexAppServerAdapterOptions,
} from "@openducktor/adapters-codex-app-server";
import { AgentSessionLiveRegistration } from "../../ports/agent-session-live-adapter-port";
import { createCodexAppServerTransportRegistry } from "../codex/codex-app-server-transport-registry";
import { createOpenCodeAgentAssetAdapter } from "../agent-assets/opencode-agent-asset-behavior";
import { createCodexLiveSessionAdapterPreparer } from "./codex-live-session-adapter";
import { createWorkflowDesignerApprovalLedger } from "../../application/mcp/workflows/designer-approval-ledger";
import { createOpenCodeLiveSessionAdapterPreparer } from "./opencode-live-session-adapter";
import {
  createLifecycle,
  createRuntimeHarness,
  ignoreObservationLoss,
  runtimeConnection,
} from "./opencode-live-session-adapter.test-support";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";

const writeSkill = (dir: string, name: string, description: string) => {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\n\nBody\n`,
    "utf8",
  );
};

describe("agentAssets profile isolation", () => {
  test("Codex live-session adapter reads user agentAssets from the profile loginFolder instead of host ~/.codex", async () => {
    const root = mkdtempSync(join(tmpdir(), "odt-codex-assets-iso-"));
    try {
      const homeDir = join(root, "home");
      const defaultCodexHome = join(homeDir, ".codex");
      const workCodexHome = join(root, "codex-work");
      writeSkill(join(defaultCodexHome, "skills"), "host-only-skill", "From default ~/.codex");
      writeSkill(join(workCodexHome, "skills"), "work-only-skill", "From work profile");

      const createController = (options: CodexAppServerAdapterOptions) => {
        const base = new CodexAppServerAdapter(options);
        base.prepareRuntime = async () => {};
        base.releaseRuntime = async () => {};
        base.listLiveSessionSnapshots = () => [];
        base.listAssetSkills = async () => ({ data: [] });
        base.listMcpServerStatuses = async () => [];
        base.requestSkillCatalogReload = () => {};
        return base;
      };

      const codexRuntime = {
        kind: "codex" as const,
        runtimeProfileId: "codex-work",
        runtimeId: "codex-rt-work",
        runtimeRoute: { type: "stdio" as const, identity: "codex-rt-work" },
        startedAt: "2026-12-06T00:00:00.000Z",
        descriptor: RUNTIME_DESCRIPTORS_BY_KIND.codex,
      };
      const profile: RuntimeProfileSettings = {
        id: "codex-work",
        runtimeKind: "codex",
        name: "Codex Work",
        enabled: true,
        executablePath: "/bin/codex",
        loginFolder: workCodexHome,
        arguments: [],
        environment: [],
      };

      const prepare = createCodexLiveSessionAdapterPreparer({
        directoriesMatch: (left, right) => Effect.succeed(left === right),
        prepareImageGenerations: async () => [],
        liveSessionLifecycle: {
          createRuntimeRegistration: (binding) =>
            new AgentSessionLiveRegistration(binding, (mutation) =>
              mutation.pipe(Effect.map(({ value }) => value)),
            ),
        },
        codexAppServer: createCodexAppServerTransportRegistry(),
        onBackgroundFailure: () => Effect.void,
        resolveRuntimePolicy: () => Effect.die("unused"),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        resolveMcpServerConfig: () => Effect.die("unused"),
        readRuntimeVersion: () => "1.0.0",
        createController,
      });

      const prepared = await Effect.runPromise(
        prepare(codexRuntime, {
          profile,
          loginFolder: workCodexHome,
          profileEnv: { HOME: homeDir, CODEX_HOME: workCodexHome },
        }),
      );
      const listed = await Effect.runPromise(
        prepared.adapter.agentAssets.list({ homeDir, repoRoot: null }),
      );
      const skillNames = listed
        .filter((record) => record.kind === "skill")
        .map((record) => record.name);

      expect(skillNames).toContain("work-only-skill");
      expect(skillNames).not.toContain("host-only-skill");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("OpenCode live-session adapter reads user agentAssets from profile OPENCODE_CONFIG_DIR instead of host default", async () => {
    const root = mkdtempSync(join(tmpdir(), "odt-opencode-assets-iso-"));
    try {
      const homeDir = join(root, "home");
      const defaultConfigDir = join(homeDir, ".config", "opencode");
      const workConfigDir = join(root, "opencode-work-config");
      writeSkill(join(defaultConfigDir, "skills"), "host-opencode-skill", "From default config");
      writeSkill(join(workConfigDir, "skills"), "work-opencode-skill", "From work profile config");

      const harness = createRuntimeHarness();
      const opencodeRuntime: RuntimeInstanceSummary = {
        kind: "opencode",
        runtimeProfileId: "opencode-work",
        runtimeId: "runtime-1",
        runtimeRoute: { type: "local_http", endpoint: "http://127.0.0.1:43123" },
        startedAt: "2026-12-06T00:00:00.000Z",
        descriptor: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
      };
      const prepare = createOpenCodeLiveSessionAdapterPreparer({
        liveSessionLifecycle: createLifecycle([]),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        designerApprovals: createWorkflowDesignerApprovalLedger(),
        prepareRuntime: async (input) => {
          const native = await harness.prepareRuntime(input);
          return {
            ...native,
            connection: {
              ...native.connection,
              agentAssets: {
                listConfigSources: async () => [],
                listAgents: async () => [],
                listSkills: async () => [],
                readMcpServers: async () => [],
                startMcpSignIn: async () => {
                  throw new Error("unused");
                },
              },
            },
          };
        },
        createAgentAssets: (assets, options) =>
          createOpenCodeAgentAssetAdapter({
            assets,
            readEnv: options?.readEnv ?? (() => ({ HOME: homeDir })),
          }),
      });

      const prepared = await Effect.runPromise(
        prepare(opencodeRuntime, ignoreObservationLoss, runtimeConnection, {
          globalConfigDirectory: workConfigDir,
          processEnv: { HOME: homeDir, OPENCODE_CONFIG_DIR: workConfigDir },
        }),
      );
      try {
        const listed = await Effect.runPromise(
          prepared.adapter.agentAssets.list({ homeDir, repoRoot: null }),
        );
        const skillNames = listed
          .filter((record) => record.kind === "skill")
          .map((record) => record.name);

        expect(skillNames).toContain("work-opencode-skill");
        expect(skillNames).not.toContain("host-opencode-skill");
      } finally {
        await Effect.runPromise(prepared.adapter.releaseRuntime());
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
