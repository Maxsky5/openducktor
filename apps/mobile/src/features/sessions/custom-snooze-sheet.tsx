import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import type { AgentChatRef } from "@openducktor/contracts";
import {
  type CustomSnoozeFields,
  customSnoozeStatus,
  SESSION_SNOOZE_LABELS,
  submitCustomSnooze,
} from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { type ReactElement, useState } from "react";
import { Platform, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { Button } from "@/ui/button";
import { FormField, SelectTrigger } from "@/ui/form-rows";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Text } from "@/ui/text";
import { useAnnounce } from "@/ui/use-announce";
import {
  customSnoozeFieldLabels,
  customSnoozeFieldsDate,
  withPickedDate,
  withPickedTime,
} from "./custom-snooze-form";

/** The session that Custom… snoozes, and the start values of the fields when the form opened. */
export type CustomSnoozeTarget = { chat: AgentChatRef; title: string; start: CustomSnoozeFields };

type FormState = {
  target: CustomSnoozeTarget;
  fields: CustomSnoozeFields;
  error: string | null;
  pending: boolean;
};

type PickerMode = "date" | "time";

const PICKED = { date: withPickedDate, time: withPickedTime } as const;

/**
 * The desktop Custom… snooze dialog: a date and a time that start at tomorrow, 9:00 AM, and
 * Snooze. iOS shows the compact system pickers in the form. Android shows fields that open the
 * system date and time dialogs. When the host refuses the snooze, the form stays open with the
 * picked values and shows the reason.
 */
export function CustomSnoozeSheet({
  target,
  snooze,
  onClose,
}: {
  target: CustomSnoozeTarget | null;
  /** Rejects with the reason of the host. */
  snooze: (chat: AgentChatRef, wakeAt: number) => Promise<void>;
  onClose: () => void;
}): ReactElement {
  // Each open starts again from its start values. The closing sheet keeps its last values.
  const [form, setForm] = useState<FormState | null>(null);
  if (target !== null && form?.target !== target) {
    setForm({ target, fields: target.start, error: null, pending: false });
  }
  const pending = form?.pending ?? false;
  useAnnounce(form?.error);
  // The line under the fields follows the minute clock, so it stays current while the sheet is open.
  const fields = form?.fields;
  const status = useMinuteClockLabel((now) => (fields ? customSnoozeStatus(fields, now) : null));

  const pick = (mode: PickerMode, picked: Date): void =>
    setForm((current) =>
      current ? { ...current, fields: PICKED[mode](current.fields, picked), error: null } : current,
    );
  const submit = async (): Promise<void> => {
    if (!form || form.pending) return;
    const opened = form.target;
    setForm({ ...form, pending: true, error: null });
    const error = await submitCustomSnooze({
      fields: form.fields,
      now: Date.now(),
      snooze: (wakeAt) => snooze(opened.chat, wakeAt),
    });
    setForm((current) =>
      current?.target === opened ? { ...current, pending: false, error } : current,
    );
    if (error === null) onClose();
  };

  return (
    <InPlaceSheet
      visible={target !== null}
      title={SESSION_SNOOZE_LABELS.customTitle}
      intro={
        form ? (
          <Text variant="subhead" tone="secondary" numberOfLines={2}>
            {form.target.title}
          </Text>
        ) : null
      }
      onClose={onClose}
      dismissible={!pending}
      closeControl={false}
      footer={
        <>
          <Button
            label="Cancel"
            variant="outline"
            size="lg"
            disabled={pending}
            onPress={onClose}
            fill
            style={styles.action}
          />
          <Button
            label={SESSION_SNOOZE_LABELS.customSubmit}
            icon="alarm-clock"
            size="lg"
            loading={pending}
            command
            onPress={() => void submit()}
            fill
            style={styles.action}
          />
        </>
      }
    >
      {form ? (
        <View style={styles.fields}>
          <SnoozeField
            label="Date"
            mode="date"
            fields={form.fields}
            disabled={pending}
            onPick={pick}
          />
          <SnoozeField
            label="Time"
            mode="time"
            fields={form.fields}
            disabled={pending}
            onPick={pick}
          />
          {/* One line in a fixed slot: the wake time, or the reason in its place. */}
          <Text
            variant="footnote"
            weight={form.error ? "medium" : "regular"}
            tone={form.error ? "red" : "secondary"}
            accessibilityLiveRegion="polite"
          >
            {form.error ?? status}
          </Text>
        </View>
      ) : null}
    </InPlaceSheet>
  );
}

/** One field of the form, with the native picker of the platform. */
function SnoozeField({
  label,
  mode,
  fields,
  disabled,
  onPick,
}: {
  label: string;
  mode: PickerMode;
  fields: CustomSnoozeFields;
  disabled: boolean;
  onPick: (mode: PickerMode, picked: Date) => void;
}): ReactElement {
  const theme = useAppTheme();
  const value = customSnoozeFieldsDate(fields);
  if (Platform.OS === "android") {
    return (
      <FormField label={label}>
        <SelectTrigger
          value={customSnoozeFieldLabels(fields)[mode]}
          placeholder={label}
          icon={mode === "date" ? "calendar" : "clock"}
          disabled={disabled}
          accessibilityLabel={label}
          onPress={() =>
            DateTimePickerAndroid.open({
              value,
              mode,
              onValueChange: (_event, picked) => onPick(mode, picked),
            })
          }
        />
      </FormField>
    );
  }
  return (
    <FormField label={label}>
      <DateTimePicker
        value={value}
        mode={mode}
        display="compact"
        disabled={disabled}
        themeVariant={theme.scheme}
        accentColor={theme.colors.tint}
        accessibilityLabel={label}
        onValueChange={(_event, picked) => onPick(mode, picked)}
        style={styles.picker}
      />
    </FormField>
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: { gap: theme.space.lg },
  picker: { alignSelf: "flex-start" },
  action: { flex: 1, flexBasis: 0, minWidth: 0 },
}));
