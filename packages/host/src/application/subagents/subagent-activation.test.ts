import { test, expect } from "bun:test";
import { Effect } from "effect";
import {
  type AgentSessionLiveRef,
  type AgentSessionAuthorizedRoot,
  type RuntimeSessionScope,
  type SubagentBinding,
  DEFAULT_AGENT_RUNTIMES,
} from "@openducktor/contracts";
import type { WorkflowRolePolicyResolver } from "@openducktor/core";
import { createRunnerSessionRolePolicies } from "../agent-sessions/session-role-policies";
import { createStartedSessionRoots } from "../agent-sessions/started-session-roots";
import { type ActivationInput, createSubagentActivations } from "./subagent-activation";

const sessionScope: RuntimeSessionScope = {
  kind: "workflow",
  workspaceId: "repo",
  taskId: "a",
  role: "build",
};
const base = {
  runnerId: "runner",
  workspaceId: "repo",
  workingDirectory: "/checkout",
  sessionScope,
};
const parent: AgentSessionLiveRef = {
  runnerId: "runner",
  workspaceId: "repo",
  workingDirectory: "/checkout",
  runtimeKind: "codex",
  runtimeProfileId: "codex",
  externalSessionId: "parent",
};
const model = {
  runtimeKind: "claude",
  runtimeProfileId: "second",
  providerId: "provider",
  modelId: "opus",
} as const;
const start = (subagentId: string, source = parent): ActivationInput => ({
  ...base,
  runtimeKind: "claude",
  runtimeProfileId: "second",
  model,
  delegation: { subagentId, parent: source },
});
const startedAt = "2026-09-10T00:00:00Z";
function fixture(
  restored: AgentSessionAuthorizedRoot[] = [],
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver = () => ({
    tools: ["odt_read_task", "odt_start_subagent"],
    readOnly: true,
  }),
) {
  const settings = structuredClone(DEFAULT_AGENT_RUNTIMES);
  const roots = createStartedSessionRoots();
  const started = new Map<string, SubagentBinding>();
  const activations = createSubagentActivations({
    readSessionRootRefs: () => Effect.succeed(restored),
    resolveWorkflowRolePolicy,
    resolveAdapter: () => Effect.succeed({ isSessionReadOnly: () => Effect.succeed(false) }),
    agentRuntimes: { readAgentRuntimes: () => Effect.succeed(settings) },
    live: {
      sessionActivations: roots.activations,
      read: (ref) =>
        Effect.succeed({
          type: "live",
          session: {
            ref,
            activity: "running",
            title: "Session",
            startedAt,
            pendingApprovals: [],
            pendingQuestions: [],
            contextUsage: null,
          },
        }),
    },
    queries: {
      loadRuntimeCatalog: () =>
        Effect.succeed({
          models: {
            status: "available",
            catalog: {
              models: [
                {
                  id: "opus",
                  providerId: model.providerId,
                  providerName: "Provider",
                  modelId: "opus",
                  modelName: "Opus",
                  variants: [],
                },
              ],
              defaultModelsByProvider: {},
            },
          },
        }),
    },
    runtimeProfiles: {
      requireProfileForKind: (runtimeKind, id) =>
        Effect.succeed({
          profileId: id!,
          profile: {
            runtimeKind,
            id: id!,
            name: "Target",
            enabled: true,
            arguments: [],
            loginFolder: null,
            executablePath: "",
            environment: [],
            createdAt: 0,
            removedAt: null,
            removed: false,
          },
        }),
    },
  });
  const activate = (
    input: ActivationInput,
    readOnly = false,
    externalSessionId: string | null = null,
  ) =>
    Effect.runPromise(
      activations.activate(
        input,
        externalSessionId,
        {
          tools: [
            "odt_create_task",
            "odt_read_task",
            "odt_start_subagent",
            "odt_set_pull_request",
            "odt_browser_click",
            "odt_publish_html",
          ],
          readOnly,
        },
        ({ runnerId, runtimeKind, workingDirectory, sessionScope }) =>
          Effect.sync(() => {
            if (sessionScope.subagent)
              started.set(sessionScope.subagent.subagentId, sessionScope.subagent.binding);
            return {
              runnerId,
              workingDirectory,
              runtimeKind,
              status: "idle",
              startedAt,
              externalSessionId: sessionScope.subagent?.subagentId ?? parent.externalSessionId,
            };
          }),
      ),
    );
  return { settings, started, activate, activations, roots };
}
test("a launch uses the live parent policy at each depth and keeps siblings separate", async () => {
  const { activate, started, settings, activations, roots } = fixture();
  await activate({ ...base, runtimeKind: "codex" });
  settings.codex.defaults.sandboxMode = "danger-full-access";
  const [a, b] = await Promise.all([activate(start("first"), true), activate(start("second"))]);
  expect(started.get("first")?.rolePolicy.readOnly).toBe(true);
  expect(started.get("second")?.rolePolicy.readOnly).toBe(false);
  expect(b.delegation?.mcpTools).not.toContain("odt_browser_click");
  expect(b.delegation?.mcpTools).not.toContain("odt_publish_html");
  expect(b.delegation?.native).toEqual([expect.objectContaining({ kind: "claude" })]);
  expect(a.delegation?.mcpTools).toEqual(["odt_read_task", "odt_start_subagent"]);
  const child: AgentSessionLiveRef = {
    ...parent,
    runtimeKind: "claude",
    runtimeProfileId: "second",
    externalSessionId: a.externalSessionId,
  };
  const next = await activate(start("nested", child));
  expect(next.delegation?.rolePolicy).toEqual(a.delegation?.rolePolicy);
  expect(activations.scopeFor({ ...child, sessionScope }).sessionScope.subagent?.binding).toEqual(
    a.delegation,
  );
  roots.releaseSession(child);
  await expect(activate(start("released", child))).rejects.toThrow("no longer active");
});
test("a verified live parent restored by snapshot keeps its saved workflow role and profile", async () => {
  const { activate } = fixture([{ ...parent, sessionScope }]);
  await expect(
    activate(start("other", { ...parent, runtimeProfileId: "unrelated" })),
  ).rejects.toThrow("no longer active");
  expect((await activate(start("review"))).delegation?.rolePolicy).toEqual({
    tools: ["odt_read_task", "odt_start_subagent"],
    readOnly: true,
  });
  const duplicate = fixture([
    { ...parent, sessionScope },
    { ...parent, sessionScope },
  ]);
  await expect(duplicate.activate(start("unsafe"))).rejects.toThrow("no longer active");
});

test("continuing a released workflow parent requires its role and binds it to the next child", async () => {
  const policies = createRunnerSessionRolePolicies();
  const { activate, activations, roots } = fixture([], policies.resolve);
  const review = { ...sessionScope, role: "qa" };
  const ref = { ...parent, runtimeKind: "claude" as const, runtimeProfileId: "claude" };
  const input = { ...ref, sessionScope: review };
  await activate(input, true);
  roots.releaseSession(ref);
  const resume = () =>
    Effect.runPromise(
      activations.activate(input, ref.externalSessionId, null, () =>
        Effect.succeed({ ...ref, status: "idle", startedAt }),
      ),
    );
  await expect(resume()).rejects.toThrow("no loaded role policy");
  expect(roots.activations.get(ref)).toBeUndefined();
  const policy: SubagentBinding["rolePolicy"] = {
    tools: ["odt_read_task", "odt_start_subagent"],
    readOnly: true,
  };
  policies.prime(
    { ...review, externalSessionId: ref.externalSessionId },
    {
      status: "bound",
      policy,
      readOnlyRejection: null,
    },
  );
  await resume();
  const child = await activate({ ...start("nested", ref), sessionScope: review });
  expect(child.delegation?.rolePolicy).toEqual(policy);
  expect(child.delegation?.mcpTools).toEqual(policy.tools);
});

test.each(["resume", "restore"] as const)(
  "a writable role cannot mask a saved read-only parent on %s",
  async (operation) => {
    const saved: SubagentBinding = {
      native: [],
      mcpTools: ["odt_read_task", "odt_publish_html"],
      rolePolicy: { tools: ["odt_read_task", "odt_publish_html"], readOnly: true },
    };
    const root = {
      ...parent,
      sessionScope: {
        ...sessionScope,
        subagent: { subagentId: parent.externalSessionId, binding: saved },
      },
    };
    const { activate, settings, started } = fixture([root], () => ({
      tools: ["odt_read_task", "odt_start_subagent"],
      readOnly: false,
    }));
    settings.codex.roleOverrides.build = { sandboxMode: "read-only" };
    if (operation === "resume") await activate(root, false, parent.externalSessionId);
    else await activate(start("review"));
    const binding = started.get(operation === "resume" ? parent.externalSessionId : "review");
    expect(binding?.rolePolicy).toEqual({ readOnly: true, tools: ["odt_read_task"] });
    expect(binding?.native[0]?.kind).toBe(operation === "resume" ? "codex" : "claude");
  },
);

test("a second activation keeps the read-only limit and uses the current target settings", async () => {
  const { activate, started, settings } = fixture();
  const saved: SubagentBinding = {
    native: [],
    rolePolicy: { tools: ["odt_read_task", "odt_publish_html"], readOnly: false },
    mcpTools: ["odt_read_task", "odt_publish_html"],
  };
  const root = {
    ...base,
    runtimeKind: "claude" as const,
    sessionScope: { ...sessionScope, subagent: { subagentId: "review", binding: saved } },
  };
  settings.claude.defaults.permissionMode = "default";
  await activate(root, true, "review");
  settings.claude.defaults = { ...settings.claude.defaults, permissionMode: "bypassPermissions" };
  await activate(root, false, "review");
  const current = started.get("review");
  expect(current?.rolePolicy).toEqual({ readOnly: true, tools: ["odt_read_task"] });
  expect(current?.native[0]).toMatchObject({
    kind: "claude",
    policy: { permissionMode: "bypassPermissions" },
  });
});

test("a writable unrestricted role keeps the HTML preview tool", async () => {
  const { activate, settings } = fixture();
  settings.claude.defaults.permissionMode = "bypassPermissions";
  await activate({ ...base, runtimeKind: "claude" });
  const result = await activate(
    start("review", { ...parent, runtimeKind: "claude", runtimeProfileId: "claude" }),
  );
  expect(result.delegation?.mcpTools).toContain("odt_publish_html");
});

test("an imported parent can delegate only after attachment and only in its selected profile", async () => {
  const { activate, activations } = fixture();
  const sessionScope = { kind: "repository", workspaceId: "repo" } as const;
  const imported = { ...parent, sessionScope, runtimeProfileId: "native" };
  const launch = () => activate({ ...start("review", imported), sessionScope });
  const attach = activations.attachImport(imported, Effect.void);
  await expect(launch()).rejects.toThrow("no longer active");
  await Effect.runPromise(attach);
  await expect(launch()).resolves.toMatchObject({ externalSessionId: "review" });
  await expect(activate({ ...start("other"), sessionScope })).rejects.toThrow("no longer active");
});

const runtimes = ["codex", "claude", "antigravity", "opencode"] as const;
for (const runtimeKind of runtimes) {
  test.each(runtimes)(
    `a ${runtimeKind} session starts a %s child with its own native settings`,
    async (target) => {
      const { activate, settings } = fixture();
      settings.opencode.defaults.rules = [{ permission: "read", pattern: ".env", action: "ask" }];
      settings.claude.defaults.permissionMode = "default";
      const source = { ...parent, runtimeKind, runtimeProfileId: runtimeKind };
      await activate({ ...base, runtimeKind });
      const child = await activate({
        ...start("review", source),
        runtimeKind: target,
        runtimeProfileId: target,
        model: { ...model, runtimeKind: target, runtimeProfileId: target },
      });
      expect(child.delegation?.native).toEqual([expect.objectContaining({ kind: target })]);
      expect(child.delegation?.rolePolicy.readOnly).toBe(false);
      expect(child.delegation?.mcpTools).toContain("odt_read_task");
      expect(child.delegation?.mcpTools).not.toContain("odt_create_task");
    },
  );
}

test("a handoff intersects the saved binding with the resumed session's stricter policy", async () => {
  const { activate, settings } = fixture();
  const scope = { kind: "repository", workspaceId: "repo" } as const;
  const source = { ...parent, externalSessionId: "review" };
  await activate({ ...parent, sessionScope: scope });
  const original = await activate({
    ...start("review"),
    sessionScope: scope,
    runtimeKind: "codex",
    runtimeProfileId: "codex",
    model: { ...model, runtimeKind: "codex", runtimeProfileId: "codex" },
  });
  const saved = { subagentId: "review", binding: original.delegation! };
  expect(saved.binding.rolePolicy.readOnly).toBe(false);
  settings.codex.defaults.sandboxMode = "read-only";
  await activate({ ...source, sessionScope: { ...scope, subagent: saved } }, false, "review");
  const handoff = (ref: AgentSessionLiveRef) =>
    activate({
      ...start("review"),
      sessionScope: scope,
      delegation: { ...saved, source: ref },
    });
  await expect(handoff(parent)).rejects.toThrow("no longer active");
  const moved = await handoff(source);
  expect(moved.delegation?.rolePolicy.readOnly).toBe(true);
  expect(moved.delegation?.native).toEqual([expect.objectContaining({ kind: "claude" })]);
});

test("rejects a foreign checkout, stale profile and a substituted model before a native launch", async () => {
  const { activate, started } = fixture();
  await activate({ ...base, runtimeKind: "codex" });
  await expect(activate({ ...start("a"), workingDirectory: "/other" })).rejects.toThrow(
    "no longer active",
  );
  await expect(activate(start("b", { ...parent, runtimeProfileId: "other" }))).rejects.toThrow(
    "no longer active",
  );
  await expect(activate({ ...start("c"), model: { ...model, modelId: "alias" } })).rejects.toThrow(
    "exact enabled",
  );
  expect(started.size).toBe(0);
});
