import type { AgentChatRef } from "@openducktor/contracts";
import {
  type CustomSnoozeFields,
  SESSION_SNOOZE_LABELS,
} from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import { useCustomSnoozeForm } from "@openducktor/frontend-core/sessions/navigation/use-custom-snooze-form";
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

/** The session that Custom… snoozes. */
export type CustomSnoozeTarget = { chat: AgentChatRef; title: string };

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
  onClose,
}: {
  target: CustomSnoozeTarget | null;
  onClose: () => void;
}): ReactElement | null {
  // Each open mounts a new form, from the start values. The closing sheet keeps its last values.
  const [shown, setShown] = useState<{ target: CustomSnoozeTarget; open: number } | null>(null);
  if (target !== null && shown?.target !== target) {
    setShown({ target, open: (shown?.open ?? 0) + 1 });
  }
  if (!shown) return null;
  return (
    <CustomSnoozeForm
      key={shown.open}
      target={shown.target}
      visible={target !== null}
      onClose={onClose}
    />
  );
}

function CustomSnoozeForm({
  target,
  visible,
  onClose,
}: {
  target: CustomSnoozeTarget;
  visible: boolean;
  onClose: () => void;
}): ReactElement {
  const form = useCustomSnoozeForm(target.chat);
  const { fields, pending, error } = form;
  useAnnounce(error);
  const pick = (mode: PickerMode, picked: Date): void =>
    form.update((current) => PICKED[mode](current, picked));
  const submit = async (): Promise<void> => {
    if (await form.submit()) onClose();
  };

  return (
    <InPlaceSheet
      visible={visible}
      title={SESSION_SNOOZE_LABELS.customTitle}
      intro={
        <Text variant="subhead" tone="secondary" numberOfLines={2}>
          {target.title}
        </Text>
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
      <View style={styles.fields}>
        <SnoozeField label="Date" mode="date" fields={fields} disabled={pending} onPick={pick} />
        <SnoozeField label="Time" mode="time" fields={fields} disabled={pending} onPick={pick} />
        {/* One line in a fixed slot: the wake time, or the reason in its place. */}
        <Text
          variant="footnote"
          weight={error ? "medium" : "regular"}
          tone={error ? "red" : "secondary"}
          accessibilityLiveRegion="polite"
        >
          {form.status}
        </Text>
      </View>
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
