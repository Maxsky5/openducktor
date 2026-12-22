import { describe, expect, test } from "bun:test";
import {
  AGENT_NOTIFICATION_KIND_VALUES,
  NOTIFICATION_CUE_VALUES,
  TASK_NOTIFICATION_KIND_VALUES,
  SESSION_NOTIFICATION_RULES,
  createDefaultNotificationSettings,
  notificationKindSettingOf,
  notificationOccurrenceSchema,
  notificationNavigationTargetSchema,
  notificationOsDeliveryRequestSchema,
  notificationSettingsSchema,
} from "./notification-schemas";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

describe("notification contracts", () => {
  test.each(["permission", "question"] as const)(
    "retains long %s request identities",
    (inputKind) => {
      const target = {
        type: "pending_input",
        workspaceId: "repo",
        taskId: "task",
        session: {
          runnerId: RUNNER_ID,
          externalSessionId: "session",
          runtimeKind: "codex",
          workingDirectory: "/repo",
        },
        inputKind,
        requestId: "request-".repeat(300),
      };
      expect(notificationNavigationTargetSchema.parse(target)).toEqual(target);
      expect(
        notificationNavigationTargetSchema.safeParse({ ...target, requestId: " " }).success,
      ).toBe(false);
    },
  );

  test("ships the agent and task catalogues and defaults", () => {
    const settings = createDefaultNotificationSettings();

    expect(AGENT_NOTIFICATION_KIND_VALUES).toEqual([
      "agent.permission_requested",
      "agent.question_asked",
      "agent.session_error",
      "agent.session_started",
      "agent.session_idle",
    ]);
    expect(TASK_NOTIFICATION_KIND_VALUES).toEqual(["task.auto_close_blocked"]);
    expect(Object.keys(settings.kinds)).toEqual([
      ...AGENT_NOTIFICATION_KIND_VALUES,
      ...TASK_NOTIFICATION_KIND_VALUES,
    ]);
    expect(settings).toMatchObject({
      globalCue: "chime",
      volumePercent: 30,
      osFocus: "suppress_if_focused",
      soundFocus: "mute_while_focused",
    });
    expect(settings.kinds).toEqual({
      "agent.permission_requested": { enabled: true, target: "both", sound: "bloom" },
      "agent.question_asked": { enabled: true, target: "both", sound: "bloom" },
      "agent.session_error": { enabled: true, target: "both", sound: "inherit" },
      "agent.session_started": { enabled: true, target: "in_app", sound: "inherit" },
      "agent.session_idle": { enabled: false, target: "both", sound: "inherit" },
      "task.auto_close_blocked": { enabled: true, target: "both", sound: "inherit" },
    });
  });

  test("accepts a saved config without a task kind, so the host can add its default", () => {
    const settings = createDefaultNotificationSettings();
    const { "task.auto_close_blocked": _removed, ...kinds } = settings.kinds;

    expect(notificationSettingsSchema.parse({ ...settings, kinds }).kinds).toEqual(kinds);
  });

  test("adds the workflow kinds that the caller supplies", () => {
    const blocked = { enabled: true, target: "both", sound: "bloom" } as const;
    const settings = createDefaultNotificationSettings({ "workflow.blocked": blocked });

    expect(settings.kinds["workflow.blocked"]).toEqual(blocked);
    expect(notificationSettingsSchema.parse(settings)).toEqual(settings);
  });

  test("requires every agent kind and rejects kinds outside both catalogues", () => {
    const settings = createDefaultNotificationSettings();
    const { "agent.session_idle": _removed, ...kinds } = settings.kinds;
    const setting = { enabled: true, target: "both", sound: "inherit" };

    expect(notificationSettingsSchema.safeParse({ ...settings, kinds }).success).toBe(false);
    expect(
      notificationSettingsSchema.safeParse({
        ...settings,
        kinds: { ...settings.kinds, "release.draft": setting },
      }).success,
    ).toBe(false);
  });

  test("keeps Snooze ended outside kinds, so an older client still reads the settings", () => {
    const settings = createDefaultNotificationSettings();
    const { snoozeEnded, ...older } = settings;
    const setting = { enabled: true, target: "both", sound: "inherit" };

    expect(snoozeEnded).toEqual(SESSION_NOTIFICATION_RULES["session.snooze_ended"].default);
    expect(notificationSettingsSchema.parse(older)).toEqual(older);
    expect(
      notificationSettingsSchema.safeParse({
        ...settings,
        kinds: { ...settings.kinds, "session.snooze_ended": setting },
      }).success,
    ).toBe(false);
    expect(notificationKindSettingOf(settings, "session.snooze_ended")).toBe(snoozeEnded);
    expect(notificationKindSettingOf(settings, "agent.session_error")).toBe(
      settings.kinds["agent.session_error"],
    );
  });

  test("reads the session archive rules from their own fields", () => {
    const settings = createDefaultNotificationSettings();

    expect(notificationKindSettingOf(settings, "session.auto_archived")).toEqual({
      enabled: true,
      target: "in_app",
      sound: "inherit",
    });
    expect(notificationKindSettingOf(settings, "session.auto_archive_blocked")).toEqual({
      enabled: true,
      target: "both",
      sound: "inherit",
    });
    const {
      sessionAutoArchived: _archived,
      sessionAutoArchiveBlocked: _blocked,
      ...older
    } = settings;
    expect(notificationSettingsSchema.parse(older)).toEqual(older);
  });

  test("accepts a Snooze ended occurrence", () => {
    const occurrence = {
      occurrenceId: "session.snooze_ended:repo:chat:1",
      kind: "session.snooze_ended",
      workspaceId: "repo",
      repositoryLabel: "Repo",
      sessionLabel: "Review",
      status: "Back in the session list of Repo.",
      navigationTarget: {
        type: "agent_session",
        workspaceId: "repo",
        session: {
          runnerId: RUNNER_ID,
          externalSessionId: "session",
          runtimeKind: "codex",
          workingDirectory: "/repo",
        },
      },
    };
    expect(notificationOccurrenceSchema.parse(occurrence)).toEqual(occurrence);
  });

  test("exposes all 17 Cuelume cues", () => {
    expect(NOTIFICATION_CUE_VALUES).toEqual([
      "chime",
      "sparkle",
      "droplet",
      "bloom",
      "whisper",
      "tick",
      "press",
      "release",
      "toggle",
      "success",
      "error",
      "page",
      "loading",
      "ready",
      "pulse",
      "scan",
      "arrival",
    ]);
  });

  test("defaults a missing notification settings object without sharing nested state", () => {
    const first = notificationSettingsSchema.parse(undefined);
    const second = notificationSettingsSchema.parse(undefined);

    first.kinds["agent.session_idle"].enabled = true;
    expect(second).toEqual(createDefaultNotificationSettings());
  });

  test("rejects unsafe occurrence fields and runtime routes", () => {
    const occurrence = {
      occurrenceId: "agent.session_started:/repo:session-1",
      kind: "agent.session_started",
      workspaceId: "repo",
      repositoryLabel: "Repo",
      task: { id: "task-1", title: "Build notifications" },
      role: "build",
      sessionLabel: "Builder session",
      status: "Agent Session started.",
      navigationTarget: {
        type: "agent_session",
        workspaceId: "repo",
        taskId: "task-1",
        session: {
          runnerId: RUNNER_ID,
          externalSessionId: "session-1",
          runtimeKind: "codex",
          workingDirectory: "/repo/worktree",
        },
      },
    } as const;

    expect(notificationOccurrenceSchema.parse(occurrence)).toEqual(occurrence);
    expect(() =>
      notificationOccurrenceSchema.parse({ ...occurrence, rawPrompt: "secret" }),
    ).toThrow();
    expect(() =>
      notificationOccurrenceSchema.parse({
        ...occurrence,
        navigationTarget: {
          ...occurrence.navigationTarget,
          runtimeEndpoint: "http://127.0.0.1:3000",
        },
      }),
    ).toThrow();
  });

  test("requires OS delivery to be silent", () => {
    const request = {
      occurrenceId: "workflow.closed:/repo:task-1:event-1",
      title: "Task Closed - task-1",
      body: "Repo - Build notifications",
      silent: true,
      navigationTarget: {
        type: "kanban_task",
        workspaceId: "repo",
        taskId: "task-1",
      },
    } as const;

    expect(notificationOsDeliveryRequestSchema.parse(request)).toEqual(request);
    for (const purpose of ["notification", "test"] as const) {
      expect(notificationOsDeliveryRequestSchema.parse({ ...request, purpose })).toEqual({
        ...request,
        purpose,
      });
    }
    expect(() =>
      notificationOsDeliveryRequestSchema.parse({ ...request, purpose: "background_test" }),
    ).toThrow();
    expect(() =>
      notificationOsDeliveryRequestSchema.parse({ ...request, silent: false }),
    ).toThrow();
  });

  test("allows exact repository session routes without a task", () => {
    const target = {
      type: "agent_session",
      workspaceId: "repo",
      session: {
        runnerId: RUNNER_ID,
        externalSessionId: "session-1",
        runtimeKind: "codex",
        workingDirectory: "/repo/worktree",
      },
    } as const;

    expect(notificationNavigationTargetSchema.parse(target)).toEqual(target);
  });
});
