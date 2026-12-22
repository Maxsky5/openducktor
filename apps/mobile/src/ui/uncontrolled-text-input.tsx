import { type ReactElement, useCallback, useLayoutEffect, useRef, useState } from "react";
import { TextInput, type TextInputProps } from "react-native";
import { useAppTheme } from "@/theme/app-theme-context";
import {
  clearSyncedEmitted,
  createUncontrolledTextSync,
  isExternalTextUpdate,
  recordNativeTextChange,
  type UncontrolledTextSyncState,
} from "./uncontrolled-text-sync";
import { useFontScale } from "./window-metrics";

type UncontrolledTextInputProps = Omit<TextInputProps, "defaultValue" | "value"> & {
  value: string;
  onChangeText: (text: string) => void;
};

/**
 * A multiline `TextInput` kept uncontrolled while the user types, so Fabric never echoes keystrokes
 * back into native attributed text / Editable buffers (which jumps layout and flickers on newlines).
 * External updates such as Revert, image insertion, or async loads briefly pass `value` for one
 * layout pass so React Native sends `setTextAndSelection` in place without unmounting the input or
 * dismissing the keyboard, then return to uncontrolled mode before paint.
 *
 * When theme or system font scale changes (or on blur once native and JS match), `defaultValue`
 * advances to `value` so Fabric's `TextAttributes` rebuild never overwrites unsaved edits with a
 * stale initial `defaultValue` or collapses multi-line height on iOS.
 */
export function UncontrolledTextInput({
  value,
  onChangeText,
  onBlur,
  ...props
}: UncontrolledTextInputProps): ReactElement {
  const { name: themeName } = useAppTheme();
  const fontScale = useFontScale();
  const [sync, setSync] = useState<{
    defaultValue: string;
    controlled: string | undefined;
  }>(() => ({ defaultValue: value, controlled: undefined }));
  const initialValueRef = useRef(value);
  const syncStateRef = useRef<UncontrolledTextSyncState | null>(null);
  const visualEnvRef = useRef({ themeName, fontScale });
  const getSyncState = useCallback((): UncontrolledTextSyncState => {
    if (syncStateRef.current === null) {
      syncStateRef.current = createUncontrolledTextSync(initialValueRef.current);
    }
    return syncStateRef.current;
  }, []);
  useLayoutEffect(() => {
    const visualEnvChanged =
      visualEnvRef.current.themeName !== themeName || visualEnvRef.current.fontScale !== fontScale;
    visualEnvRef.current = { themeName, fontScale };
    if (isExternalTextUpdate(getSyncState(), value)) {
      setSync((current) =>
        current.defaultValue === value && current.controlled === value
          ? current
          : { defaultValue: value, controlled: value },
      );
      return;
    }
    setSync((current) => {
      const nextDefault = visualEnvChanged ? value : current.defaultValue;
      if (current.defaultValue === nextDefault && current.controlled === undefined) {
        return current;
      }
      return { defaultValue: nextDefault, controlled: undefined };
    });
  }, [fontScale, getSyncState, sync.controlled, themeName, value]);
  const handleChangeText = useCallback(
    (text: string) => {
      recordNativeTextChange(getSyncState(), text);
      onChangeText(text);
    },
    [getSyncState, onChangeText],
  );
  const handleBlur = useCallback(
    (event: Parameters<NonNullable<TextInputProps["onBlur"]>>[0]) => {
      const state = syncStateRef.current;
      if (state && clearSyncedEmitted(state)) {
        const syncedText = state.prevProp;
        setSync((current) =>
          current.defaultValue === syncedText && current.controlled === undefined
            ? current
            : { defaultValue: syncedText, controlled: undefined },
        );
      }
      onBlur?.(event);
    },
    [onBlur],
  );
  return (
    <TextInput
      defaultValue={sync.defaultValue}
      value={sync.controlled}
      onChangeText={handleChangeText}
      onBlur={handleBlur}
      {...props}
    />
  );
}
