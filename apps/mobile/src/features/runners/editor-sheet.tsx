import type { PropsWithChildren } from "react";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { FormBody, FormLead } from "@/ui/form-rows";
import type { IconName } from "@/ui/icon";
import { InPlaceSheet } from "@/ui/in-place-sheet";

/** The footer of a runner sheet, as the desktop dialog footer: Cancel, then the one action. */
export function SheetActions({
  label,
  icon,
  pending,
  onSubmit,
  onCancel,
}: {
  label: string;
  icon: IconName;
  pending: boolean;
  /** Null while the action is not possible. */
  onSubmit: (() => void) | null;
  onCancel: () => void;
}) {
  return (
    <>
      <Button
        label="Cancel"
        icon="x"
        variant="outline"
        size="lg"
        disabled={pending}
        onPress={onCancel}
      />
      <Button
        label={label}
        icon={icon}
        size="lg"
        fill
        style={styles.submit}
        command
        loading={pending}
        disabled={!onSubmit}
        onPress={() => onSubmit?.()}
      />
    </>
  );
}

/** A form of a runner setting, as the desktop settings dialog. */
export function EditorSheet({
  visible,
  title,
  description,
  saving,
  saveLabel,
  error,
  onSave,
  onCancel,
  children,
}: PropsWithChildren<{
  visible: boolean;
  title: string;
  description?: string;
  saving: boolean;
  saveLabel: string;
  /** Why the last save did not finish. */
  error?: string | null | undefined;
  /** Null while the values are not valid or did not change. */
  onSave: (() => void) | null;
  onCancel: () => void;
}>) {
  return (
    <InPlaceSheet
      visible={visible}
      title={title}
      dismissible={!saving}
      closeControl={false}
      padded={false}
      onClose={onCancel}
      footer={
        <SheetActions
          label={saveLabel}
          icon="save"
          pending={saving}
          onSubmit={onSave}
          onCancel={onCancel}
        />
      }
    >
      <FormBody>
        {description ? <FormLead text={description} /> : null}
        {children}
        {error ? (
          <Callout tone="destructive" title="The change did not finish" message={error} />
        ) : null}
      </FormBody>
    </InPlaceSheet>
  );
}

/** Drops the saved value: back to the default, or gone when nothing else sets it. */
export function ClearSetting({
  label,
  disabled,
  onPress,
}: {
  label: "Reset" | "Delete" | "Remove";
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      label={label}
      icon={label === "Reset" ? "rotate-ccw" : "trash-2"}
      variant="outline"
      command
      disabled={disabled}
      onPress={onPress}
    />
  );
}

const styles = StyleSheet.create({ submit: { flex: 1 } });
