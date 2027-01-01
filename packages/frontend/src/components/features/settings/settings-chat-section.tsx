import {
  CHAT_DIFF_HEIGHT_VALUES,
  CHAT_DIFF_INDICATOR_VALUES,
  CHAT_DIFF_STYLE_VALUES,
  CHAT_HUNK_SEPARATOR_VALUES,
  CHAT_LINE_OVERFLOW_VALUES,
  type ChatSettings,
  REMOTE_COMPOSER_PREDICTIONS_CAPABILITY,
  REMOTE_TOOL_GROUP_VISIBLE_CALLS_CAPABILITY,
  TOOL_GROUP_VISIBLE_CALLS_RANGE,
} from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import type { ReactElement } from "react";
import { isApplePlatform } from "@/lib/device-platform";
import { SettingsNumberRow } from "./settings-number-row";
import { SettingsSwitchRow } from "./settings-switch-row";
import {
  type SettingsSegmentedOption,
  SettingsSegmentedOptionRow,
} from "./settings-segmented-option-row";

type SettingsChatSectionProps = {
  chat: ChatSettings;
  disabled: boolean;
  onUpdateChat: (updater: (current: ChatSettings) => ChatSettings) => void;
};

const toSegmentedOptions = <Value extends string>(
  values: readonly Value[],
  labelsByValue: Record<Value, string>,
): SettingsSegmentedOption<Value>[] =>
  values.map((value) => ({ value, label: labelsByValue[value] }));

const diffStyleOptions = toSegmentedOptions(CHAT_DIFF_STYLE_VALUES, {
  split: "Split",
  unified: "Unified",
});

const diffIndicatorOptions = toSegmentedOptions(CHAT_DIFF_INDICATOR_VALUES, {
  bars: "Bars",
  classic: "Classic",
  none: "None",
});

const diffHeightOptions = toSegmentedOptions(CHAT_DIFF_HEIGHT_VALUES, {
  full: "Full",
  scroll: "Scroll",
});

const lineOverflowOptions = toSegmentedOptions(CHAT_LINE_OVERFLOW_VALUES, {
  wrap: "Wrap",
  scroll: "Scroll",
});

const hunkSeparatorOptions = toSegmentedOptions(CHAT_HUNK_SEPARATOR_VALUES, {
  "line-info": "Line info",
  "line-info-basic": "Line info basic",
  metadata: "Metadata",
  simple: "Simple",
});

export function SettingsChatSection({
  chat,
  disabled,
  onUpdateChat,
}: SettingsChatSectionProps): ReactElement {
  // An older host refuses these settings in a settings save, so each row shows only on a host that
  // has its setting.
  const composerPredictionsAvailable = useHostCapability(REMOTE_COMPOSER_PREDICTIONS_CAPABILITY);
  const toolGroupVisibleCallsAvailable = useHostCapability(
    REMOTE_TOOL_GROUP_VISIBLE_CALLS_CAPABILITY,
  );
  return (
    <div className="grid gap-4 p-4">
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-foreground">Session settings</h3>
        <p className="text-xs text-muted-foreground">
          Choose how sessions look and how you send messages.
        </p>
      </div>

      <SettingsSwitchRow
        title="Steer messages by default"
        description={`After you save, Enter and Send steer messages. ${isApplePlatform() ? "Cmd+Enter" : "Ctrl+Enter"} uses ordinary delivery, which queues messages while the session works or already has queued messages.`}
        checked={chat.steerMessagesByDefault}
        disabled={disabled}
        ariaLabel="Steer messages by default"
        onCheckedChange={(checked) =>
          onUpdateChat((current) => ({ ...current, steerMessagesByDefault: checked }))
        }
      />

      {composerPredictionsAvailable ? (
        <SettingsSwitchRow
          title="Suggest next prompt"
          description="After a turn completes, an empty composer shows a predicted next message when the runtime sends one. Press Tab to use it. Each prediction uses one more cached model request of your plan, and it runs no tools. Open sessions can need a restart to apply a change."
          checked={chat.composerPredictions}
          disabled={disabled}
          ariaLabel="Suggest next prompt"
          onCheckedChange={(checked) =>
            onUpdateChat((current) => ({ ...current, composerPredictions: checked }))
          }
        />
      ) : null}

      <SettingsSwitchRow
        title="Auto-resume after usage limits"
        description="When a session stops on a usage limit and the harness reports a reset time, OpenDucktor resumes the session after the reset."
        checked={chat.autoResumeAfterUsageLimits}
        disabled={disabled}
        ariaLabel="Auto-resume after usage limits"
        onCheckedChange={(checked) =>
          onUpdateChat((current) => ({ ...current, autoResumeAfterUsageLimits: checked }))
        }
      />

      <SettingsSwitchRow
        title="Show thinking messages"
        description="Thinking messages are hidden by default. When enabled, they will appear in session transcripts after you save settings."
        checked={chat.showThinkingMessages}
        disabled={disabled}
        ariaLabel="Show thinking messages in session transcripts"
        onCheckedChange={(checked) =>
          onUpdateChat((current) => ({ ...current, showThinkingMessages: checked }))
        }
      />

      <SettingsSwitchRow
        title="Group tool calls"
        description="Consecutive commands, file reads, searches, and other tool calls show as one group that you can fold. When disabled, each call shows as its own row. Changes apply after you save settings."
        checked={chat.groupToolCalls}
        disabled={disabled}
        ariaLabel="Group tool calls in session transcripts"
        onCheckedChange={(checked) =>
          onUpdateChat((current) => ({ ...current, groupToolCalls: checked }))
        }
      />

      <SettingsSwitchRow
        title="Collapse finished tool calls"
        description="A group of tool calls folds once all its calls ended and the agent wrote after it. A group that you open stays open. Needs grouped tool calls. Changes apply after you save settings."
        checked={chat.collapseFinishedToolCalls}
        disabled={disabled || !chat.groupToolCalls}
        ariaLabel="Collapse finished tool call groups in session transcripts"
        onCheckedChange={(checked) =>
          onUpdateChat((current) => ({ ...current, collapseFinishedToolCalls: checked }))
        }
      />

      {toolGroupVisibleCallsAvailable ? (
        <SettingsNumberRow
          title="Visible tool calls in a group"
          description="How many of its latest calls an open group shows."
          value={chat.toolGroupVisibleCalls}
          {...TOOL_GROUP_VISIBLE_CALLS_RANGE}
          disabled={disabled || !chat.groupToolCalls}
          onValueChange={(toolGroupVisibleCalls) =>
            onUpdateChat((current) => ({ ...current, toolGroupVisibleCalls }))
          }
        />
      ) : null}

      <SettingsSwitchRow
        title="Show conversation minimap"
        description="Shows your messages beside session transcripts. Changes apply after you save settings."
        checked={chat.showConversationMinimap}
        disabled={disabled}
        ariaLabel="Show conversation minimap beside session transcripts"
        onCheckedChange={(checked) =>
          onUpdateChat((current) => ({ ...current, showConversationMinimap: checked }))
        }
      />

      <SettingsSwitchRow
        title="Expand file diffs by default"
        description="File diffs in session transcripts will start expanded after you save settings."
        checked={chat.expandFileDiffsByDefault}
        disabled={disabled}
        ariaLabel="Expand file diffs by default in session transcripts"
        onCheckedChange={(checked) =>
          onUpdateChat((current) => ({ ...current, expandFileDiffsByDefault: checked }))
        }
      />

      <SettingsSegmentedOptionRow
        title="Diff style"
        description="Choose how file diffs are displayed in session transcripts."
        value={chat.diffStyle}
        options={diffStyleOptions}
        disabled={disabled}
        onValueChange={(diffStyle) => onUpdateChat((current) => ({ ...current, diffStyle }))}
      />

      <SettingsSegmentedOptionRow
        title="Diff indicators"
        description="Choose the visual markers shown next to added and removed lines."
        value={chat.diffIndicators}
        options={diffIndicatorOptions}
        disabled={disabled}
        onValueChange={(diffIndicators) =>
          onUpdateChat((current) => ({ ...current, diffIndicators }))
        }
      />

      <SettingsSegmentedOptionRow
        title="Diff height"
        description="Choose whether transcript diffs expand fully or use the compact scroll area."
        value={chat.diffHeight}
        options={diffHeightOptions}
        disabled={disabled}
        onValueChange={(diffHeight) => onUpdateChat((current) => ({ ...current, diffHeight }))}
      />

      <SettingsSegmentedOptionRow
        title="Line overflow"
        description="Choose whether long diff lines wrap or require horizontal scrolling."
        value={chat.lineOverflow}
        options={lineOverflowOptions}
        disabled={disabled}
        onValueChange={(lineOverflow) => onUpdateChat((current) => ({ ...current, lineOverflow }))}
      />

      <SettingsSegmentedOptionRow
        title="Hunk separators"
        description="Choose the separator style for collapsed unchanged regions in transcript diffs."
        value={chat.hunkSeparators}
        options={hunkSeparatorOptions}
        disabled={disabled}
        onValueChange={(hunkSeparators) =>
          onUpdateChat((current) => ({ ...current, hunkSeparators }))
        }
      />

      <div className="rounded-md border border-border bg-well-60 p-3 text-xs text-muted-foreground">
        Changes to session settings apply after you save your settings.
      </div>
    </div>
  );
}
