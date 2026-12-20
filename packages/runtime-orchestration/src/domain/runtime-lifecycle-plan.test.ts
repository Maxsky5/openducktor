import { describe, expect, test } from "bun:test";
import type { AgentSessionLiveSnapshot, RuntimeProfileSettings } from "@openducktor/contracts";
import {
  groupSessionsByWorkspace,
  planSettingsChange,
  settingsActionKey,
} from "./runtime-lifecycle-plan";

const snapshot = (
  externalSessionId: string,
  overrides: Partial<AgentSessionLiveSnapshot> = {},
): AgentSessionLiveSnapshot => ({
  ref: {
    runnerId: "00000000-0000-4000-8000-000000000001",
    workspaceId: "w1",
    runtimeKind: "opencode",
    workingDirectory: "/repo",
    externalSessionId,
  },
  activity: "running",
  title: externalSessionId,
  startedAt: "2026-11-21T10:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
  ...overrides,
});

describe("groupSessionsByWorkspace", () => {
  test("marks only a session that waits on background tasks", () => {
    const [group] = groupSessionsByWorkspace(
      [{ workspaceId: "w1", workspaceName: "Repo" }],
      [
        snapshot("replying", { foregroundTurnActive: true }),
        snapshot("waiting", {
          foregroundTurnActive: false,
          backgroundTasks: [
            { taskId: "shell-1", kind: "command", title: "bun run dev", stop: { allowed: true } },
          ],
        }),
      ],
    );

    expect(group?.sessions.map((session) => session.waitingOnBackground)).toEqual([
      undefined,
      true,
    ]);
  });
});

describe("settingsActionKey", () => {
  test("stays stable across different generated profile IDs for newly created profiles", () => {
    const existing: RuntimeProfileSettings = {
      id: "codex",
      runtimeKind: "codex",
      name: "Codex",
      enabled: true,
      executablePath: "/usr/bin/codex",
      loginFolder: null,
      arguments: [],
      environment: [],
    };
    const makeCreated = (id: string): RuntimeProfileSettings => ({
      id,
      runtimeKind: "codex",
      name: "Work",
      enabled: true,
      executablePath: "/usr/bin/codex",
      loginFolder: "/tmp/codex-work",
      arguments: [],
      environment: [],
    });

    const previewChange = planSettingsChange(
      [existing],
      [{ ...existing, enabled: false }, makeCreated("codex-aaaa1111")],
    );
    const confirmChange = planSettingsChange(
      [existing],
      [{ ...existing, enabled: false }, makeCreated("codex-bbbb2222")],
    );

    expect(settingsActionKey(previewChange)).toBe(settingsActionKey(confirmChange));
    expect(previewChange.plans.find((plan) => plan.profile.name === "Work")?.created).toBe(true);
  });

  test("plans secret changes as replace and name-only edits without restart", () => {
    const before: RuntimeProfileSettings[] = [
      {
        id: "codex",
        runtimeKind: "codex",
        name: "Codex",
        enabled: true,
        executablePath: "/bin/codex",
        loginFolder: null,
        arguments: [],
        environment: [],
      },
    ];
    const renamed = before.map((profile) => ({ ...profile, name: "Personal" }));
    const renamePlan = planSettingsChange(before, renamed);
    expect(renamePlan.lifecycleProfileIds).toEqual([]);
    expect(renamePlan.plans).toHaveLength(1);
    expect(renamePlan.plans[0]?.effect).toBeNull();

    const preferencePlan = planSettingsChange(
      before,
      before.map((profile) => ({
        ...profile,
        disabledModels: [{ providerId: "openai", modelIds: ["model"] }],
      })),
    );
    expect(preferencePlan.lifecycleProfileIds).toEqual([]);
    expect(preferencePlan.plans).toMatchObject([{ effect: null }]);
    const secretPlan = planSettingsChange(before, before, new Set(["codex"]));
    expect(secretPlan.lifecycleProfileIds).toEqual(["codex"]);
    expect(secretPlan.plans[0]?.effect).toBe("replace");
  });
});
