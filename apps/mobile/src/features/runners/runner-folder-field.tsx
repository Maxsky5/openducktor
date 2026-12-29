import type { RunnerId } from "@openducktor/contracts";
import { useState } from "react";
import { Button } from "@/ui/button";
import { TextField } from "@/ui/fields";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { RunnerFolderPicker, type RunnerFolderPickerProps } from "./runner-folder-picker";

/** The path of a folder on a runner, typed or chosen in the folder picker of that runner. */
export function RunnerFolderField({
  runnerId,
  label,
  value,
  onChange,
  onPick = onChange,
  placeholder = "Full folder path",
  hint,
  disabled,
  ...picker
}: Pick<RunnerFolderPickerProps, "confirmLabel" | "requireGitRepo" | "initialPath"> & {
  runnerId: RunnerId;
  label: string;
  value: string;
  onChange: (path: string) => void;
  /** Takes the folder of the picker, when it is not the value itself. */
  onPick?: (path: string) => void;
  placeholder?: string;
  hint?: string;
  disabled: boolean;
}) {
  const [browse, setBrowse] = useState(false);
  return (
    <>
      <TextField
        label={label}
        labelAction={
          <Button
            label="Browse"
            accessibilityLabel="Browse folders"
            size="sm"
            variant="outline"
            icon="folder-open"
            command
            disabled={disabled}
            onPress={() => {
              blurFocusedField();
              setBrowse(true);
            }}
          />
        }
        value={value}
        onChangeText={onChange}
        multiline
        scrollEnabled={false}
        submitBehavior="blurAndSubmit"
        returnKeyType="done"
        mono
        editable={!disabled}
        placeholder={placeholder}
        hint={hint}
      />
      <RunnerFolderPicker
        {...picker}
        visible={browse}
        runnerId={runnerId}
        title="Choose a folder"
        onClose={() => setBrowse(false)}
        onSelect={(path) => {
          onPick(path);
          setBrowse(false);
        }}
      />
    </>
  );
}
