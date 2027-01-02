import { workflowReferenceSchema } from "./workflow-reference-schemas";
import { z } from "zod";
import { withMaxUtf16Length } from "./string-schemas";
import { agentSessionLiveRefSchema } from "./agent-session-schemas";
import { agentRoleSchema } from "./agent-workflow-schemas";
import { agentSessionRecordSchema } from "./session-schemas";
import { agentSessionLivePendingApprovalRequestSchema } from "./agent-session-live-schemas";

export const AGENT_NOTIFICATION_KIND_VALUES = [
  "agent.permission_requested",
  "agent.question_asked",
  "agent.session_error",
  "agent.session_started",
  "agent.session_idle",
] as const;

/** Notifications of host task actions that no user started, such as a pull request sync. */
export const TASK_NOTIFICATION_KIND_VALUES = ["task.auto_close_blocked"] as const;

/**
 * Notifications of a session or a Routine that no agent sent. They have their own settings field, not a key of
 * `kinds`, because an older client rejects an unknown key of `kinds`.
 */
export const SESSION_NOTIFICATION_KIND_VALUES = [
  "session.snooze_ended",
  "session.auto_archived",
  "session.auto_archive_blocked",
  "routine.run_problem",
] as const;

/** Notifications of the machine of a runner. They have their own settings field too. */
export const RUNNER_NOTIFICATION_KIND_VALUES = ["runner.resources_low"] as const;

export const NOTIFICATION_CUE_VALUES = [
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
] as const;

export const NOTIFICATION_TARGET_VALUES = ["in_app", "os", "both"] as const;
export const NOTIFICATION_OS_FOCUS_VALUES = ["suppress_if_focused", "always_send"] as const;
export const NOTIFICATION_SOUND_FOCUS_VALUES = ["mute_while_focused", "always_play"] as const;

export const agentNotificationKindSchema = z.enum(AGENT_NOTIFICATION_KIND_VALUES);
export const taskNotificationKindSchema = z.enum(TASK_NOTIFICATION_KIND_VALUES);
/** The notification of a workflow state. The workflow of the task names it. */
export const workflowNotificationKindSchema = z.templateLiteral(["workflow.", z.string().min(1)]);
export const notificationKindSchema = z.union([
  agentNotificationKindSchema,
  taskNotificationKindSchema,
  workflowNotificationKindSchema,
]);
export const sessionNotificationKindSchema = z.enum(SESSION_NOTIFICATION_KIND_VALUES);
export const runnerNotificationKindSchema = z.enum(RUNNER_NOTIFICATION_KIND_VALUES);
/** The kind of a notification occurrence: a kind of `kinds`, a session kind, or a runner kind. */
export const notificationOccurrenceKindSchema = z.union([
  notificationKindSchema,
  sessionNotificationKindSchema,
  runnerNotificationKindSchema,
]);
export const notificationCueSchema = z.enum(NOTIFICATION_CUE_VALUES);
export const notificationTargetSchema = z.enum(NOTIFICATION_TARGET_VALUES);
export const notificationSoundSchema = z.union([
  z.literal("inherit"),
  z.literal("none"),
  notificationCueSchema,
]);
export const notificationOsFocusSchema = z.enum(NOTIFICATION_OS_FOCUS_VALUES);
export const notificationSoundFocusSchema = z.enum(NOTIFICATION_SOUND_FOCUS_VALUES);

export type AgentNotificationKind = z.infer<typeof agentNotificationKindSchema>;
export type TaskNotificationKind = z.infer<typeof taskNotificationKindSchema>;
export type WorkflowNotificationKind = z.infer<typeof workflowNotificationKindSchema>;
export type NotificationKind = z.infer<typeof notificationKindSchema>;
export type SessionNotificationKind = z.infer<typeof sessionNotificationKindSchema>;
export type RunnerNotificationKind = z.infer<typeof runnerNotificationKindSchema>;
export type NotificationOccurrenceKind = z.infer<typeof notificationOccurrenceKindSchema>;
export type NotificationCue = z.infer<typeof notificationCueSchema>;
export type NotificationTarget = z.infer<typeof notificationTargetSchema>;
export type NotificationSound = z.infer<typeof notificationSoundSchema>;

export const notificationKindSettingSchema = z.strictObject({
  enabled: z.boolean(),
  target: notificationTargetSchema,
  sound: notificationSoundSchema,
});
export type NotificationKindSetting = z.infer<typeof notificationKindSettingSchema>;

const DEFAULT_AGENT_NOTIFICATION_KIND_SETTINGS = {
  "agent.permission_requested": { enabled: true, target: "both", sound: "bloom" },
  "agent.question_asked": { enabled: true, target: "both", sound: "bloom" },
  "agent.session_error": { enabled: true, target: "both", sound: "inherit" },
  "agent.session_started": { enabled: true, target: "in_app", sound: "inherit" },
  "agent.session_idle": { enabled: false, target: "both", sound: "inherit" },
} satisfies Record<AgentNotificationKind, NotificationKindSetting>;

/**
 * Configs from before a task kind have no setting for it, so the host adds these defaults when it
 * reads the settings.
 */
export const DEFAULT_TASK_NOTIFICATION_KIND_SETTINGS = {
  "task.auto_close_blocked": { enabled: true, target: "both", sound: "inherit" },
} satisfies Record<TaskNotificationKind, NotificationKindSetting>;

/**
 * The settings field and the default of each rule outside `kinds`. A config from before a rule has no field
 * for it, so the host adds the default when it reads the settings.
 */
export const OWN_FIELD_NOTIFICATION_RULES = {
  "session.snooze_ended": {
    field: "snoozeEnded",
    default: { enabled: true, target: "both", sound: "inherit" },
  },
  "session.auto_archived": {
    field: "sessionAutoArchived",
    default: { enabled: true, target: "in_app", sound: "inherit" },
  },
  "session.auto_archive_blocked": {
    field: "sessionAutoArchiveBlocked",
    default: { enabled: true, target: "both", sound: "inherit" },
  },
  "runner.resources_low": {
    field: "runnerResourcesLow",
    default: { enabled: true, target: "in_app", sound: "inherit" },
  },
  "routine.run_problem": {
    field: "routineProblem",
    default: { enabled: true, target: "both", sound: "inherit" },
  },
} as const satisfies Record<
  OwnFieldNotificationKind,
  { field: string; default: NotificationKindSetting }
>;

/** The kinds whose setting has its own field. */
export type OwnFieldNotificationKind = SessionNotificationKind | RunnerNotificationKind;

/** The host adds the workflow kinds of the workflow and rejects other workflow kinds. */
const notificationKindSettingsSchema = z
  .record(notificationKindSchema, notificationKindSettingSchema)
  .superRefine((kinds, context) => {
    for (const kind of AGENT_NOTIFICATION_KIND_VALUES) {
      if (kinds[kind]) continue;
      context.addIssue({ code: "custom", path: [kind], message: `Add the ${kind} setting.` });
    }
  });

export const notificationSettingsSchema = z
  .strictObject({
    globalCue: notificationCueSchema,
    volumePercent: z.number().int().min(0).max(100),
    osFocus: notificationOsFocusSchema,
    soundFocus: notificationSoundFocusSchema,
    kinds: notificationKindSettingsSchema,
    /** The **Snooze ended** setting. A host without session snoozes has no field. */
    snoozeEnded: notificationKindSettingSchema.optional(),
    /** The **Session archived** setting. A host without session pull requests has no field. */
    sessionAutoArchived: notificationKindSettingSchema.optional(),
    /** The **Session not archived** setting. A host without session pull requests has no field. */
    sessionAutoArchiveBlocked: notificationKindSettingSchema.optional(),
    /** The **Runner low on memory or disk** setting. A host without runner resources has no field. */
    runnerResourcesLow: notificationKindSettingSchema.optional(),
    /** The **Routine missed or failed** setting. A host without Routines has no field. */
    routineProblem: notificationKindSettingSchema.optional(),
  })
  .default(() => createDefaultNotificationSettings());
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;

/** The settings with the default of each rule outside `kinds` that they lack. */
export function withOwnFieldNotificationDefaults(
  settings: NotificationSettings,
): NotificationSettings {
  const complete = { ...settings };
  for (const rule of Object.values(OWN_FIELD_NOTIFICATION_RULES))
    complete[rule.field] ??= { ...rule.default };
  return complete;
}

export function createDefaultNotificationSettings(): NotificationSettings {
  return withOwnFieldNotificationDefaults({
    globalCue: "chime",
    volumePercent: 30,
    osFocus: "suppress_if_focused",
    soundFocus: "mute_while_focused",
    kinds: notificationKindSettingsSchema.parse({
      ...DEFAULT_AGENT_NOTIFICATION_KIND_SETTINGS,
      ...DEFAULT_TASK_NOTIFICATION_KIND_SETTINGS,
    }),
  });
}

export const isSessionNotificationKind = (
  kind: NotificationOccurrenceKind,
): kind is SessionNotificationKind => sessionNotificationKindSchema.safeParse(kind).success;

const hasOwnField = (kind: NotificationOccurrenceKind): kind is OwnFieldNotificationKind =>
  Object.hasOwn(OWN_FIELD_NOTIFICATION_RULES, kind);

/** The setting of one occurrence kind. A session or runner kind reads its own field. */
export function notificationKindSettingOf(
  settings: NotificationSettings,
  kind: NotificationOccurrenceKind,
): NotificationKindSetting | undefined {
  return hasOwnField(kind)
    ? settings[OWN_FIELD_NOTIFICATION_RULES[kind].field]
    : settings.kinds[kind];
}

const notificationRepoTargetFields = {
  workspaceId: agentSessionLiveRefSchema.shape.workspaceId,
} as const;

const notificationTaskTargetFields = {
  ...notificationRepoTargetFields,
  taskId: withMaxUtf16Length(z.string().trim().min(1), 128),
} as const;

const notificationSessionTargetFields = {
  ...notificationRepoTargetFields,
  taskId: withMaxUtf16Length(z.string().trim().min(1), 128).optional(),
} as const;

export const notificationSessionIdentitySchema = z.strictObject({
  runnerId: agentSessionRecordSchema.shape.runnerId,
  externalSessionId: agentSessionRecordSchema.shape.externalSessionId,
  runtimeKind: agentSessionRecordSchema.shape.runtimeKind,
  workingDirectory: agentSessionRecordSchema.shape.workingDirectory,
});
export type NotificationSessionIdentity = z.infer<typeof notificationSessionIdentitySchema>;

export const notificationNavigationTargetSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("notification_settings") }),
  z.strictObject({
    type: z.literal("agent_studio_task"),
    ...notificationTaskTargetFields,
    preferredRole: agentRoleSchema.optional(),
  }),
  z.strictObject({
    type: z.literal("agent_session"),
    ...notificationSessionTargetFields,
    session: notificationSessionIdentitySchema,
  }),
  z.strictObject({
    type: z.literal("pending_input"),
    ...notificationSessionTargetFields,
    session: notificationSessionIdentitySchema,
    inputKind: z.enum(["permission", "question"]),
    requestId: agentSessionLivePendingApprovalRequestSchema.shape.requestId,
  }),
  z.strictObject({
    type: z.literal("session_error"),
    ...notificationSessionTargetFields,
    session: notificationSessionIdentitySchema,
    errorId: withMaxUtf16Length(z.string().trim().min(1), 512),
  }),
  z.strictObject({
    type: z.literal("kanban_task"),
    ...notificationTaskTargetFields,
  }),
  /** Opens Archived sessions of the workspace on this session. */
  z.strictObject({
    type: z.literal("archived_workspace_session"),
    ...notificationRepoTargetFields,
    sessionId: withMaxUtf16Length(z.string().trim().min(1), 128),
  }),
  /** Opens the Processes view, which shows the resources of each machine. */
  z.strictObject({ type: z.literal("processes") }),
  /** Opens the session of a Routine Run while it exists, and the Routine otherwise. */
  z.strictObject({
    type: z.literal("routine"),
    ...notificationRepoTargetFields,
    routineId: withMaxUtf16Length(z.string().trim().min(1), 128),
    sessionId: withMaxUtf16Length(z.string().trim().min(1), 128).optional(),
  }),
]);
export type NotificationNavigationTarget = z.infer<typeof notificationNavigationTargetSchema>;

export const notificationOccurrenceSchema = z.strictObject({
  workspaceId: agentSessionLiveRefSchema.shape.workspaceId,
  workflow: workflowReferenceSchema.optional(),
  copy: z.strictObject({ title: z.string(), body: z.string() }).optional(),
  occurrenceId: withMaxUtf16Length(z.string().trim().min(1), 1024),
  kind: notificationOccurrenceKindSchema,
  repositoryLabel: withMaxUtf16Length(z.string().trim().min(1), 120),
  task: z
    .strictObject({
      id: withMaxUtf16Length(z.string().trim().min(1), 128),
      title: withMaxUtf16Length(z.string().trim().min(1), 240).optional(),
    })
    .optional(),
  role: agentRoleSchema.optional(),
  sessionLabel: withMaxUtf16Length(z.string().trim().min(1), 120).optional(),
  status: withMaxUtf16Length(z.string().trim().min(1), 240),
  navigationTarget: notificationNavigationTargetSchema,
});
export type NotificationOccurrence = z.infer<typeof notificationOccurrenceSchema>;

export const NOTIFICATION_OS_PLATFORM_VALUES = ["electron", "browser", "unavailable"] as const;
export const NOTIFICATION_OS_PERMISSION_VALUES = [
  "not_applicable",
  "prompt",
  "denied",
  "granted",
] as const;

export const notificationOsCapabilitySchema = z.strictObject({
  platform: z.enum(NOTIFICATION_OS_PLATFORM_VALUES),
  supported: z.boolean(),
  permission: z.enum(NOTIFICATION_OS_PERMISSION_VALUES),
  canGuaranteeSilent: z.boolean(),
  canOpenSystemSettings: z.boolean(),
  failureMessage: withMaxUtf16Length(z.string().trim().min(1), 500).optional(),
});
export type NotificationOsCapability = z.infer<typeof notificationOsCapabilitySchema>;

/**
 * The OS permission of a denied delivery. `prompt`: the user has not chosen yet, so a test
 * notification can ask for the permission.
 */
const notificationDeliveryPermissionSchema = z
  .enum(NOTIFICATION_OS_PERMISSION_VALUES)
  .extract(["denied", "prompt"]);
export type NotificationDeliveryPermission = z.infer<typeof notificationDeliveryPermissionSchema>;

export const notificationOsDeliveryRequestSchema = z.strictObject({
  purpose: z.enum(["notification", "test"]).optional(),
  occurrenceId: withMaxUtf16Length(z.string().trim().min(1), 1024),
  title: withMaxUtf16Length(z.string().trim().min(1), 180),
  body: withMaxUtf16Length(z.string().trim().min(1), 500),
  silent: z.literal(true),
  navigationTarget: notificationNavigationTargetSchema,
});
export type NotificationOsDeliveryRequest = z.infer<typeof notificationOsDeliveryRequestSchema>;

export const notificationDeliveryResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("shown") }),
  z.strictObject({
    status: z.literal("unsupported"),
    message: withMaxUtf16Length(z.string().trim().min(1), 500),
  }),
  z.strictObject({
    status: z.literal("denied"),
    permission: notificationDeliveryPermissionSchema,
    message: withMaxUtf16Length(z.string().trim().min(1), 500),
  }),
  z.strictObject({
    status: z.literal("failed"),
    message: withMaxUtf16Length(z.string().trim().min(1), 500),
  }),
]);
export type NotificationDeliveryResult = z.infer<typeof notificationDeliveryResultSchema>;

export const notificationClickEventSchema = z.strictObject({
  navigationTarget: notificationNavigationTargetSchema,
});
export type NotificationClickEvent = z.infer<typeof notificationClickEventSchema>;
