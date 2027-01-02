import {
  AGENT_NOTIFICATION_KIND_VALUES,
  REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
  REMOTE_ROUTINES_CAPABILITY,
  REMOTE_SESSION_SNOOZE_CAPABILITY,
  OWN_FIELD_NOTIFICATION_RULES,
  type OwnFieldNotificationKind,
  RUNNER_RESOURCES_CAPABILITY,
  notificationKindSettingOf,
  TASK_NOTIFICATION_KIND_VALUES,
  type NotificationCue,
  type NotificationKind,
  type NotificationKindSetting,
  type NotificationSettings,
  type NotificationTarget,
} from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { Bell, BellRing } from "lucide-react";
import { memo, useMemo, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useWorkflowSettings } from "@openducktor/frontend-core/queries/workflow-settings";
import {
  NOTIFICATION_KIND_DESCRIPTIONS,
  NOTIFICATION_KIND_LABELS,
} from "@openducktor/frontend-core/notifications/catalogue";
import { useNotificationContext } from "@/state/notifications/notification-context";
import {
  TEST_SYSTEM_NOTIFICATION_LABEL,
  useNotificationTestControls,
} from "@/state/notifications/use-notification-test-controls";
import { NotificationPermissionNotice } from "./notification-permission-notice";
import {
  createNotificationSoundOptions,
  notificationCueOptions,
  resolveNotificationCuePickerValue,
} from "./settings-notification-sound-options";
import { NotificationSoundPicker } from "./settings-notification-sound-picker";

/** One notification row: its text, and where its setting lives in the notification settings. */
type NotificationKindEntry = {
  key: string;
  label: string;
  description: string;
  read: (settings: NotificationSettings) => NotificationKindSetting | undefined;
  write: (settings: NotificationSettings, setting: NotificationKindSetting) => NotificationSettings;
};

/** A kind of `kinds`. */
const kindEntry = (
  id: NotificationKind,
  label: string,
  description: string,
): NotificationKindEntry => ({
  key: id,
  label,
  description,
  read: (settings) => settings.kinds[id],
  write: (settings, setting) => ({ ...settings, kinds: { ...settings.kinds, [id]: setting } }),
});

const AGENT_NOTIFICATION_KINDS = AGENT_NOTIFICATION_KIND_VALUES.map((id) =>
  kindEntry(id, NOTIFICATION_KIND_LABELS[id], NOTIFICATION_KIND_DESCRIPTIONS[id]),
);

/** A rule with its own settings field, which only a host with its capability has. */
const ownFieldEntry = (kind: OwnFieldNotificationKind): NotificationKindEntry => ({
  key: kind,
  label: NOTIFICATION_KIND_LABELS[kind],
  description: NOTIFICATION_KIND_DESCRIPTIONS[kind],
  read: (settings) => notificationKindSettingOf(settings, kind),
  write: (settings, setting) => ({
    ...settings,
    [OWN_FIELD_NOTIFICATION_RULES[kind].field]: setting,
  }),
});

const AGENT_NOTIFICATION_KINDS_WITH_SNOOZE = [
  ...AGENT_NOTIFICATION_KINDS,
  ownFieldEntry("session.snooze_ended"),
];

const RUNNER_NOTIFICATION_KINDS = [ownFieldEntry("runner.resources_low")];

type SegmentedOption<Value extends string> = {
  value: Value;
  label: string;
};

const targetOptions: SegmentedOption<NotificationTarget>[] = [
  { value: "in_app", label: "In-app" },
  { value: "os", label: "System" },
  { value: "both", label: "Both" },
];

const osFocusOptions: SegmentedOption<NotificationSettings["osFocus"]>[] = [
  { value: "suppress_if_focused", label: "When unfocused" },
  { value: "always_send", label: "Always" },
];

const soundFocusOptions: SegmentedOption<NotificationSettings["soundFocus"]>[] = [
  { value: "mute_while_focused", label: "Mute when focused" },
  { value: "always_play", label: "Always play" },
];

const deliveryFailureLabels = {
  in_app: "Last in-app error",
  os: "Last system notification error",
  sound: "Last sound error",
  coordination: "Last browser notification coordination error",
};

type SettingsRadioGroupProps<Value extends string> = {
  label: string;
  value: Value;
  options: readonly SegmentedOption<Value>[];
  disabled: boolean;
  onValueChange: (value: Value) => void;
};

function SettingsRadioGroup<Value extends string>({
  label,
  value,
  options,
  disabled,
  onValueChange,
}: SettingsRadioGroupProps<Value>): ReactElement {
  return (
    <ToggleTabs
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={onValueChange}
      className="w-full"
    >
      {options.map((option) => (
        <ToggleTabsItem key={option.value} value={option.value} className="flex-1">
          {option.label}
        </ToggleTabsItem>
      ))}
    </ToggleTabs>
  );
}

type NotificationKindRowProps = {
  kind: NotificationKindEntry;
  settings: NotificationSettings;
  disabled: boolean;
  onUpdate: (updater: (current: NotificationSettings) => NotificationSettings) => void;
  onPreview: (cue: NotificationCue) => void;
};

function NotificationKindRow({
  kind,
  settings,
  disabled,
  onUpdate,
  onPreview,
}: NotificationKindRowProps): ReactElement {
  const { label: kindLabel, description } = kind;
  const kindSettings = kind.read(settings);
  if (!kindSettings) {
    throw new Error(
      `Notification settings have no ${kind.key} setting. Report this settings error.`,
    );
  }
  const selectedSound =
    kindSettings.sound === "inherit" || kindSettings.sound === "none"
      ? kindSettings.sound
      : resolveNotificationCuePickerValue(kindSettings.sound);
  const updateKind = (next: Partial<NotificationKindSetting>): void => {
    onUpdate((current) =>
      kind.write(current, {
        ...(kind.read(current) ?? kindSettings),
        ...next,
      }),
    );
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start xl:grid-cols-[minmax(15rem,1fr)_15rem_minmax(12rem,14rem)_4rem] xl:items-center">
      <div className="min-w-0 sm:col-span-2 xl:col-span-1">
        <p className="text-sm font-medium text-foreground">{kindLabel}</p>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="col-span-2 grid min-w-0 content-start gap-2 sm:col-span-1 sm:col-start-1 xl:col-start-2">
        <Label className="text-xs text-muted-foreground xl:sr-only">Delivery</Label>
        <SettingsRadioGroup
          label={`Delivery for ${kindLabel}`}
          value={kindSettings.target}
          options={targetOptions}
          disabled={disabled || !kindSettings.enabled}
          onValueChange={(target) => updateKind({ target })}
        />
      </div>
      <div className="col-span-2 grid min-w-0 content-start gap-2 sm:col-span-1 sm:col-start-2 xl:col-start-3">
        <Label className="text-xs text-muted-foreground xl:sr-only">Sound</Label>
        <NotificationSoundPicker
          label={`Sound for ${kindLabel}`}
          value={selectedSound}
          options={createNotificationSoundOptions(settings.globalCue)}
          disabled={disabled || !kindSettings.enabled}
          onValueChange={(sound) => updateKind({ sound })}
          onPreview={onPreview}
        />
      </div>
      <div className="col-start-2 row-start-1 justify-self-end sm:col-start-3 xl:col-start-4 xl:justify-self-center">
        <Switch
          checked={kindSettings.enabled}
          disabled={disabled}
          aria-label={`Enable ${kindLabel}`}
          onCheckedChange={(enabled) => updateKind({ enabled })}
        />
      </div>
    </div>
  );
}

type NotificationKindGroupProps = {
  title: string;
  kinds: readonly NotificationKindEntry[];
  settings: NotificationSettings;
  disabled: boolean;
  onUpdate: (updater: (current: NotificationSettings) => NotificationSettings) => void;
  onPreview: (cue: NotificationCue) => void;
};

const NotificationKindGroup = memo(function NotificationKindGroup({
  title,
  kinds,
  settings,
  disabled,
  onUpdate,
  onPreview,
}: NotificationKindGroupProps): ReactElement {
  return (
    <section className="grid gap-3">
      <h4 className="text-sm font-semibold text-foreground">{title}</h4>
      <div className="overflow-hidden rounded-md border border-border bg-card">
        <div className="hidden grid-cols-[minmax(15rem,1fr)_15rem_minmax(12rem,14rem)_4rem] items-center gap-4 border-b border-border bg-well-40 px-4 py-2 text-xs font-medium text-muted-foreground xl:grid">
          <span>Notification</span>
          <span>Delivery</span>
          <span>Sound</span>
          <span className="text-center">Enabled</span>
        </div>
        <div className="divide-y divide-border">
          {kinds.map((kind) => (
            <NotificationKindRow
              key={kind.key}
              kind={kind}
              settings={settings}
              disabled={disabled}
              onUpdate={onUpdate}
              onPreview={onPreview}
            />
          ))}
        </div>
      </div>
    </section>
  );
});

type FocusSettingRowProps<Value extends string> = {
  title: string;
  description: string;
  value: Value;
  options: readonly SegmentedOption<Value>[];
  disabled: boolean;
  onValueChange: (value: Value) => void;
};

function FocusSettingRow<Value extends string>({
  title,
  description,
  value,
  options,
  disabled,
  onValueChange,
}: FocusSettingRowProps<Value>): ReactElement {
  return (
    <div className="grid gap-4 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)] sm:items-center">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>
      <SettingsRadioGroup
        label={title}
        value={value}
        options={options}
        disabled={disabled}
        onValueChange={onValueChange}
      />
    </div>
  );
}

type SettingsNotificationsSectionProps = {
  notifications: NotificationSettings;
  disabled: boolean;
  onUpdateNotifications: (updater: (current: NotificationSettings) => NotificationSettings) => void;
};

const TASK_NOTIFICATION_KINDS = TASK_NOTIFICATION_KIND_VALUES.map((id) =>
  kindEntry(id, NOTIFICATION_KIND_LABELS[id], NOTIFICATION_KIND_DESCRIPTIONS[id]),
);

const PULL_REQUEST_NOTIFICATION_KINDS_WITH_SESSIONS = [
  ...TASK_NOTIFICATION_KINDS,
  ownFieldEntry("session.auto_archived"),
  ownFieldEntry("session.auto_archive_blocked"),
];

const ROUTINE_NOTIFICATION_KINDS = [ownFieldEntry("routine.run_problem")];

/**
 * The rule lists that the host can save. An older host rejects an unknown settings field on save,
 * so a rule with its own field shows only with its capability and its field.
 */
function useHostNotificationKinds(notifications: NotificationSettings) {
  const supportsSnooze = useHostCapability(REMOTE_SESSION_SNOOZE_CAPABILITY);
  const supportsSessionPullRequests = useHostCapability(REMOTE_SESSION_PULL_REQUESTS_CAPABILITY);
  const supportsRoutines = useHostCapability(REMOTE_ROUTINES_CAPABILITY);
  const showsSessionPullRequests =
    supportsSessionPullRequests &&
    notifications.sessionAutoArchived !== undefined &&
    notifications.sessionAutoArchiveBlocked !== undefined;
  const supportsRunnerResources = useHostCapability(RUNNER_RESOURCES_CAPABILITY);
  return {
    runnerKinds:
      supportsRunnerResources && notifications.runnerResourcesLow ? RUNNER_NOTIFICATION_KINDS : [],
    agentKinds:
      supportsSnooze && notifications.snoozeEnded
        ? AGENT_NOTIFICATION_KINDS_WITH_SNOOZE
        : AGENT_NOTIFICATION_KINDS,
    pullRequestKinds: showsSessionPullRequests
      ? PULL_REQUEST_NOTIFICATION_KINDS_WITH_SESSIONS
      : TASK_NOTIFICATION_KINDS,
    routineKinds:
      supportsRoutines && notifications.routineProblem ? ROUTINE_NOTIFICATION_KINDS : [],
  };
}

export function SettingsNotificationsSection({
  notifications,
  disabled,
  onUpdateNotifications,
}: SettingsNotificationsSectionProps): ReactElement {
  const workflows = useWorkflowSettings();
  const workflowNotifications = workflows.data?.workflowNotifications;
  const workflowKinds = useMemo(
    () =>
      workflowNotifications?.map((notification) =>
        kindEntry(notification.kind, notification.label, notification.description),
      ) ?? [],
    [workflowNotifications],
  );
  const { agentKinds, pullRequestKinds, routineKinds, runnerKinds } =
    useHostNotificationKinds(notifications);
  const notificationRuntime = useNotificationContext();
  const {
    capability,
    capabilityDescription,
    isOpeningSettings,
    isRequestingPermission,
    isTesting,
    openSystemSettings,
    requestPermission,
    status: testStatus,
    testNotification,
    previewCue,
  } = useNotificationTestControls(notifications);
  const isOsTestDisabled = capability?.supported === false;
  const actionsDisabled = disabled || isOpeningSettings || isTesting || isRequestingPermission;
  const deliveryFailure = notificationRuntime.deliveryFailure;
  const osDenied = deliveryFailure?.channel === "os" && deliveryFailure.osStatus === "denied";

  return (
    <div className="grid gap-6 p-4">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Notifications</h3>
        <p className="mt-2 text-xs text-muted-foreground">
          Choose which agent and workflow events notify you, where they appear, and which sound they
          play.
        </p>
      </div>

      <NotificationPermissionNotice
        capability={capability}
        description={capabilityDescription}
        disabled={actionsDisabled}
        isRequestingPermission={isRequestingPermission}
        onRequestPermission={requestPermission}
        onOpenSystemSettings={openSystemSettings}
      />

      {deliveryFailure && !osDenied ? (
        <p className="text-sm text-destructive" role="alert">
          {deliveryFailureLabels[deliveryFailure.channel]}: {deliveryFailure.message}
        </p>
      ) : null}

      <section className="grid gap-3">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h4 className="text-sm font-semibold text-foreground">Test notifications</h4>
            <p className="mt-1 text-xs text-muted-foreground">
              Send a test without changing your notification settings.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={actionsDisabled}
              onClick={() => void testNotification("in_app")}
            >
              <Bell data-icon="inline-start" /> Test in-app notification
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={actionsDisabled || isOsTestDisabled}
              onClick={() => void testNotification("os")}
            >
              <BellRing data-icon="inline-start" /> {TEST_SYSTEM_NOTIFICATION_LABEL}
            </Button>
          </div>
        </div>
        {testStatus ? (
          <p className="text-xs text-foreground" role="status">
            {testStatus}
          </p>
        ) : null}
      </section>

      <section className="grid gap-3">
        <div>
          <h4 className="text-sm font-semibold text-foreground">Sound and focus</h4>
          <p className="mt-1 text-xs text-muted-foreground">
            Set the default sound, volume, and behavior while OpenDucktor has focus.
          </p>
        </div>
        <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
          <div className="grid gap-4 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)] sm:items-center">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">Default sound</p>
              <p className="mt-1 text-xs text-muted-foreground">
                New notification rules use this sound unless you choose another one.
              </p>
            </div>
            <NotificationSoundPicker
              label="Default sound"
              value={resolveNotificationCuePickerValue(notifications.globalCue)}
              options={notificationCueOptions}
              disabled={disabled}
              onValueChange={(globalCue) =>
                onUpdateNotifications((current) => ({ ...current, globalCue }))
              }
              onPreview={previewCue}
            />
          </div>
          <div className="grid gap-4 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)] sm:items-center">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">Volume</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Applies to every notification sound.
              </p>
            </div>
            <div className="flex items-center gap-4">
              <Slider
                aria-label="Volume"
                min={0}
                max={100}
                step={1}
                value={[notifications.volumePercent]}
                disabled={disabled}
                onValueChange={(values) => {
                  const volumePercent = values[0];
                  if (volumePercent === undefined) {
                    return;
                  }
                  onUpdateNotifications((current) => ({ ...current, volumePercent }));
                }}
              />
              <output className="w-10 shrink-0 text-right text-sm tabular-nums text-muted-foreground">
                {notifications.volumePercent}%
              </output>
            </div>
          </div>
          <FocusSettingRow
            title="System notifications"
            description="Show system notifications when the app is in the background, or show them at all times."
            value={notifications.osFocus}
            options={osFocusOptions}
            disabled={disabled}
            onValueChange={(osFocus) =>
              onUpdateNotifications((current) => ({ ...current, osFocus }))
            }
          />
          <FocusSettingRow
            title="Notification sounds"
            description="Mute sounds while the app has focus, or play them at all times."
            value={notifications.soundFocus}
            options={soundFocusOptions}
            disabled={disabled}
            onValueChange={(soundFocus) =>
              onUpdateNotifications((current) => ({ ...current, soundFocus }))
            }
          />
        </div>
      </section>

      <NotificationKindGroup
        title="Agent activity"
        kinds={agentKinds}
        settings={notifications}
        disabled={disabled}
        onUpdate={onUpdateNotifications}
        onPreview={previewCue}
      />
      {workflows.error ? (
        <p role="alert">{workflows.error.message}</p>
      ) : !workflows.data ? (
        <p role="status">Loading workflow notifications...</p>
      ) : null}
      <NotificationKindGroup
        title="Workflow changes"
        kinds={workflowKinds}
        settings={notifications}
        disabled={disabled}
        onUpdate={onUpdateNotifications}
        onPreview={previewCue}
      />
      <NotificationKindGroup
        title="Pull request sync"
        kinds={pullRequestKinds}
        settings={notifications}
        disabled={disabled}
        onUpdate={onUpdateNotifications}
        onPreview={previewCue}
      />
      {routineKinds.length > 0 ? (
        <NotificationKindGroup
          title="Routines"
          kinds={routineKinds}
          settings={notifications}
          disabled={disabled}
          onUpdate={onUpdateNotifications}
          onPreview={previewCue}
        />
      ) : null}
      {runnerKinds.length > 0 ? (
        <NotificationKindGroup
          title="Runners"
          kinds={runnerKinds}
          settings={notifications}
          disabled={disabled}
          onUpdate={onUpdateNotifications}
          onPreview={previewCue}
        />
      ) : null}
    </div>
  );
}
