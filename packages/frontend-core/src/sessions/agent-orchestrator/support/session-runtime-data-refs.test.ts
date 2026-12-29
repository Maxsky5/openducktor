import { describe, expect, test } from "bun:test";
import { OPENCODE_RUNTIME_DESCRIPTOR, type RuntimeDescriptor } from "@openducktor/contracts";
import { resolveSessionRuntimeDataRefs } from "./session-runtime-data-refs";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";
import {
  identityTarget,
  sessionState,
  sessionTarget,
} from "../../../test-support/session-runtime-target-fixture";

const createRuntimeDefinitions = ({ supportsTodos }: { supportsTodos: boolean }) => {
  const runtimeDefinition: RuntimeDescriptor = structuredClone(OPENCODE_RUNTIME_DESCRIPTOR);
  runtimeDefinition.capabilities.optionalSurfaces.supportsTodos = supportsTodos;
  return [runtimeDefinition];
};

describe("resolveSessionRuntimeDataRefs", () => {
  test("returns no refs without a selected session", () => {
    expect(
      resolveSessionRuntimeDataRefs({
        workspaceId: "workspace-1",
        selectedSession: null,
        runtimePolicy: null,
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
      }),
    ).toEqual({
      kind: "none",
    });
  });

  test("reports a missing workspace without runtime refs", () => {
    expect(
      resolveSessionRuntimeDataRefs({
        workspaceId: null,
        selectedSession: sessionTarget(),
        runtimePolicy: { kind: "opencode" },
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
      }),
    ).toEqual({
      kind: "unavailable",
      error: "A workspace is required to read selected session runtime data.",
    });
  });

  test("returns stable refs without depending on runtime readiness", () => {
    expect(
      resolveSessionRuntimeDataRefs({
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(),
        runtimePolicy: { kind: "opencode" },
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
      }),
    ).toEqual({
      kind: "available",
      catalogRef: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
      },
      todosRef: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
        externalSessionId: "external-1",
        runtimePolicy: { kind: "opencode" },
        sessionScope: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
      },
    });
  });

  test("returns only the catalog ref when todos are unsupported", () => {
    expect(
      resolveSessionRuntimeDataRefs({
        workspaceId: "workspace-1",
        selectedSession: identityTarget(),
        runtimePolicy: { kind: "opencode" },
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: false }),
      }),
    ).toEqual({
      kind: "available",
      catalogRef: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
      },
      todosRef: null,
    });
  });

  test("returns todo refs for a plain selected-session identity", () => {
    expect(
      resolveSessionRuntimeDataRefs({
        workspaceId: "workspace-1",
        selectedSession: identityTarget(),
        runtimePolicy: { kind: "opencode" },
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
      }),
    ).toEqual({
      kind: "available",
      catalogRef: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
      },
      todosRef: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
        externalSessionId: "external-1",
        runtimePolicy: { kind: "opencode" },
      },
    });
  });

  test("forwards repository scope from the selected session association", () => {
    expect(
      resolveSessionRuntimeDataRefs({
        workspaceId: "workspace-1",
        selectedSession: {
          ...identityTarget(),
          sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
        },
        runtimePolicy: { kind: "opencode" },
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
      }),
    ).toEqual({
      kind: "available",
      catalogRef: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
      },
      todosRef: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
        externalSessionId: "external-1",
        runtimePolicy: { kind: "opencode" },
        sessionScope: { kind: "repository", workspaceId: "workspace-1" },
      },
    });
  });

  test("fails fast on invalid selected-session runtime context", () => {
    expect(() =>
      resolveSessionRuntimeDataRefs({
        workspaceId: "workspace-1",
        selectedSession: sessionTarget(sessionState({ workingDirectory: "" })),
        runtimePolicy: { kind: "opencode" },
        runtimeDefinitions: createRuntimeDefinitions({ supportsTodos: true }),
      }),
    ).toThrow("Session workingDirectory is required to reach session 'external-1'.");
  });
});
