import { specPlanBuildWorkflow } from "@openducktor/workflows";

import { describe, expect, test } from "bun:test";
import type { RuntimeDescriptor, RuntimeKind } from "@openducktor/contracts";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  DEFAULT_AGENT_RUNTIMES,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import {
  filterRuntimeDefinitionsForDefaultSelection,
  filterRuntimeDefinitionsForRole,
  filterRuntimeDefinitionsForStartMode,
  getAvailableRuntimeDefinitions,
  resolveRuntimeKindSelection,
  runtimeSupportsRole,
  runtimeSupportsStartMode,
  validateRuntimeDefinitionForOpenDucktor,
  validateRuntimeDefinitionsForOpenDucktor,
} from "./agent-runtime";

const withCapabilities = (
  overrides: Partial<RuntimeDescriptor["capabilities"]>,
): RuntimeDescriptor => ({
  ...OPENCODE_RUNTIME_DESCRIPTOR,
  capabilities: {
    ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities,
    ...overrides,
  },
});

describe("agent-runtime capability policies", () => {
  test("lets the OpenCode descriptor cover every required workflow scope", () => {
    expect(
      specPlanBuildWorkflow.roles.filter(
        (role) => !runtimeSupportsRole(OPENCODE_RUNTIME_DESCRIPTOR, role),
      ),
    ).toEqual([]);
  });

  test("reports missing workflow tool support", () => {
    const descriptor = withCapabilities({
      workflow: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.workflow,
        supportsOdtWorkflowTools: false,
      },
    });

    expect(validateRuntimeDefinitionForOpenDucktor(descriptor)).toEqual([
      "missing OpenDucktor workflow tool support",
    ]);
  });

  test("requires read-only auto-reject safety as workflow compatibility", () => {
    const descriptor = withCapabilities({
      approvals: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.approvals,
        readOnlyAutoRejectSafe: false,
      },
    });

    expect(validateRuntimeDefinitionForOpenDucktor(descriptor)).toEqual([
      "runtime descriptor schema violation at capabilities.approvals.readOnlyAutoRejectSafe: Read-only roles must auto-reject mutating approval requests.",
    ]);
  });

  test("accepts optional capability combinations without extra invariants", () => {
    const descriptor = withCapabilities({
      optionalSurfaces: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.optionalSurfaces,
        supportsProfiles: true,
        supportsMcpStatus: false,
        supportsImageGeneration: false,
        supportsTurnGenerationRate: false,
      },
      promptInput: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.promptInput,
        supportsSlashCommands: true,
      },
    });

    expect(validateRuntimeDefinitionForOpenDucktor(descriptor)).toEqual([]);
  });

  test("fails fast on runtime descriptor schema violations before registration", () => {
    const invariantViolation: RuntimeDescriptor = {
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      capabilities: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities,
        sessionLifecycle: {
          ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle,
          supportedStartModes: ["fresh", "reuse"],
          supportsSessionFork: false,
          forkTargets: [],
        },
        promptInput: {
          ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.promptInput,
          supportsFileSearch: true,
          supportedParts: ["text"],
          supportsSkillReferences: false,
          supportsSubagentReferences: false,
        },
      },
    };

    expect(validateRuntimeDefinitionForOpenDucktor(invariantViolation)).toEqual([
      "runtime descriptor schema violation at capabilities.promptInput.supportedParts: Runtime descriptors that support slash commands must declare slash command prompt parts.",
      "runtime descriptor schema violation at capabilities.promptInput.supportedParts: Runtime descriptors that support file search must declare file or folder prompt references.",
    ]);

    const staleFlatCapability = {
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      capabilities: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities,
        supportsFileSearch: true,
      },
    };

    expect(validateRuntimeDefinitionForOpenDucktor(staleFlatCapability)).toEqual([
      'runtime descriptor schema violation at capabilities: Unrecognized key: "supportsFileSearch"',
    ]);
  });

  test("returns schema errors instead of crashing for partially migrated descriptors", () => {
    const malformedDescriptor: RuntimeDescriptor = {
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      capabilities: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities,
        // @ts-expect-error -- This fixture verifies runtime rejection of a missing workflow contract.
        workflow: undefined,
      },
    };

    expect(validateRuntimeDefinitionForOpenDucktor(malformedDescriptor)).toEqual([
      "runtime descriptor schema violation at capabilities.workflow: Invalid input: expected object, received undefined",
    ]);
  });

  test("reports broken item-level history fidelity invariants", () => {
    const descriptor = withCapabilities({
      history: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.history,
        fidelity: "item",
        stableItemIds: false,
        exposesCompletionState: false,
      },
    });

    expect(validateRuntimeDefinitionForOpenDucktor(descriptor)).toEqual([
      "runtime descriptor schema violation at capabilities.history.stableItemIds: Runtime descriptors with item-level history fidelity must expose stable item IDs.",
      "runtime descriptor schema violation at capabilities.history.exposesCompletionState: Runtime descriptors with item-level history fidelity must expose item completion state.",
    ]);
  });

  test("reports a session fork without a fork target", () => {
    const descriptor = withCapabilities({
      sessionLifecycle: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle,
        supportedStartModes: ["fresh", "reuse", "fork"],
        supportsSessionFork: true,
        forkTargets: [],
      },
    });

    expect(validateRuntimeDefinitionForOpenDucktor(descriptor)).toEqual([
      "runtime descriptor schema violation at capabilities.sessionLifecycle.forkTargets: Runtime descriptors that support session forks must declare at least one fork target.",
    ]);
  });

  test("reports broken approval and structured input capabilities", () => {
    const approvalDescriptor = withCapabilities({
      approvals: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.approvals,
        supportedRequestTypes: ["command_execution"],
        supportedReplyOutcomes: ["reject"],
      },
    });
    const malformedCapabilities: Partial<RuntimeDescriptor["capabilities"]> = {
      structuredInput: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.structuredInput,
        // @ts-expect-error -- This fixture verifies runtime rejection of a non-boolean capability.
        supportsQuestions: "yes",
      },
    };
    const structuredInputDescriptor = withCapabilities(malformedCapabilities);

    expect(validateRuntimeDefinitionForOpenDucktor(approvalDescriptor)).toEqual([
      "runtime descriptor schema violation at capabilities.approvals.supportedReplyOutcomes: Runtime descriptors with approval requests must support at least one approval reply outcome.",
    ]);
    expect(validateRuntimeDefinitionForOpenDucktor(structuredInputDescriptor)).toEqual([
      "runtime descriptor schema violation at capabilities.structuredInput.supportsQuestions: Invalid input: expected boolean, received string",
    ]);
  });

  test("filters runtime definitions by the selected start mode", () => {
    const reuseRuntime = withCapabilities({
      sessionLifecycle: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle,
        supportedStartModes: ["fresh", "reuse"],
        supportsSessionFork: false,
        forkTargets: [],
      },
    });
    const forkRuntime = {
      ...withCapabilities({
        sessionLifecycle: {
          ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle,
          supportedStartModes: ["fresh", "fork"],
          supportsSessionFork: true,
          forkTargets: ["session"],
        },
      }),
      kind: "codex" as const,
      label: "Fork Runtime",
    };

    expect(runtimeSupportsStartMode(reuseRuntime, "reuse")).toBe(true);
    expect(runtimeSupportsStartMode(reuseRuntime, "fork")).toBe(false);
    expect(filterRuntimeDefinitionsForStartMode([reuseRuntime, forkRuntime], "reuse")).toEqual([
      reuseRuntime,
    ]);
    expect(filterRuntimeDefinitionsForStartMode([reuseRuntime, forkRuntime], "fork")).toEqual([
      forkRuntime,
    ]);
  });

  test("resolves available runtimes from enabled runtime settings", () => {
    expect(
      getAvailableRuntimeDefinitions({
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
        agentRuntimes: {
          ...DEFAULT_AGENT_RUNTIMES,
          codex: { ...DEFAULT_AGENT_RUNTIMES.codex, enabled: true },
        },
      }).map((definition) => definition.kind),
    ).toEqual(["codex"]);

    expect(
      getAvailableRuntimeDefinitions({
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
        agentRuntimes: DEFAULT_AGENT_RUNTIMES,
      }).map((definition) => definition.kind),
    ).toEqual([]);
  });

  test("reports incompatible runtime definitions with runtime-specific context", () => {
    const descriptor = withCapabilities({
      workflow: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.workflow,
        supportsOdtWorkflowTools: false,
      },
    });

    expect(validateRuntimeDefinitionsForOpenDucktor([descriptor])).toEqual([
      "Runtime 'opencode' is incompatible with OpenDucktor: missing OpenDucktor workflow tool support",
    ]);
  });

  test("runtime selection resolution never falls back to OpenCode implicitly", () => {
    const select = (
      requestedRuntimeKind: RuntimeKind | null,
      runtimeDefinitions: RuntimeDescriptor[] = [
        OPENCODE_RUNTIME_DESCRIPTOR,
        CODEX_RUNTIME_DESCRIPTOR,
      ],
    ) => resolveRuntimeKindSelection({ runtimeDefinitions, requestedRuntimeKind });
    expect(select("codex")).toBe("codex");
    expect(select("claude")).toBeNull();
    expect(select(null)).toBeNull();
    expect(select(null, [OPENCODE_RUNTIME_DESCRIPTOR])).toBeNull();
    expect(select("codex", [OPENCODE_RUNTIME_DESCRIPTOR])).toBeNull();
    expect(select("codex", [])).toBeNull();
  });

  test("uses role-specific scopes for role selection while defaults require all scopes", () => {
    const role = (roleId: string) => specPlanBuildWorkflow.roles.find(({ id }) => id === roleId)!;
    const workspaceOnly = withCapabilities({
      workflow: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.workflow,
        supportedScopes: ["workspace"],
      },
    });
    const buildAndWorkspace = withCapabilities({
      workflow: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.workflow,
        supportedScopes: ["build", "workspace"],
      },
    });
    const taskOnly = withCapabilities({
      workflow: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.workflow,
        supportedScopes: ["task"],
      },
    });

    expect(runtimeSupportsRole(OPENCODE_RUNTIME_DESCRIPTOR, role("planner"))).toBe(true);
    expect(runtimeSupportsRole(OPENCODE_RUNTIME_DESCRIPTOR, role("qa"))).toBe(true);
    expect(runtimeSupportsRole(workspaceOnly, role("spec"))).toBe(true);
    expect(runtimeSupportsRole(workspaceOnly, role("planner"))).toBe(true);
    expect(runtimeSupportsRole(workspaceOnly, role("qa"))).toBe(false);
    expect(runtimeSupportsRole(taskOnly, role("qa"))).toBe(true);
    expect(runtimeSupportsRole(taskOnly, role("build"))).toBe(false);
    expect(runtimeSupportsRole(buildAndWorkspace, role("build"))).toBe(true);
    expect(filterRuntimeDefinitionsForRole([workspaceOnly, taskOnly], role("qa"))).toEqual([
      taskOnly,
    ]);
    expect(
      filterRuntimeDefinitionsForRole([workspaceOnly, buildAndWorkspace], role("build")),
    ).toEqual([buildAndWorkspace]);
    expect(
      filterRuntimeDefinitionsForDefaultSelection(
        [workspaceOnly, buildAndWorkspace],
        specPlanBuildWorkflow.roles,
      ),
    ).toEqual([]);
    expect(
      filterRuntimeDefinitionsForDefaultSelection(
        [OPENCODE_RUNTIME_DESCRIPTOR],
        specPlanBuildWorkflow.roles,
      ),
    ).toEqual([OPENCODE_RUNTIME_DESCRIPTOR]);
  });
});
