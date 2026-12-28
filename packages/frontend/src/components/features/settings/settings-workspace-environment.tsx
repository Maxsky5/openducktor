import { type MachineEdits, workspaceEnvironmentSchema } from "@openducktor/contracts";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

type Props = {
  label: string;
  disabled: boolean;
  values: Record<string, string>;
  source?: (name: string) => string;
  overrides: Record<string, string>;
  onSave: (edit: NonNullable<MachineEdits["environment"]>, done: () => void) => void;
};

export function SettingsWorkspaceEnvironment({
  label,
  disabled,
  values,
  overrides,
  source,
  onSave,
}: Props) {
  const id = useId();
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const key = name.trim();
  const valid = key !== "" && workspaceEnvironmentSchema.safeParse({ [key]: value }).success;
  const clear = () => {
    setName("");
    setValue("");
  };
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-3">
      <legend className="mb-1 text-sm font-medium">{label}</legend>
      <p className="text-xs text-muted-foreground">
        Use non-secret values for new terminals, repository actions and removal hooks. A blank value
        sets an empty string. Clear an override to inherit its value.
      </p>
      {Object.entries(values).map(([variable, saved]) => (
        <div
          key={variable}
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2 text-sm"
        >
          <div className="grid min-w-0 gap-1">
            <code className="whitespace-pre-wrap break-all">
              {variable}={saved || '""'}
            </code>
            {source ? (
              <span className="text-xs text-muted-foreground">{source(variable)}</span>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Edit ${variable} in ${label}`}
              onClick={() => {
                setName(variable);
                setValue(saved);
              }}
            >
              Edit
            </Button>
            {Object.hasOwn(overrides, variable) ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Clear ${variable} in ${label}`}
                onClick={() =>
                  onSave({ [variable]: { type: "clear" } }, () => {
                    if (key === variable) clear();
                  })
                }
              >
                Clear override
              </Button>
            ) : null}
          </div>
        </div>
      ))}
      <div className="grid items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-key`}>Variable name</Label>
          <Input
            id={`${id}-key`}
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(key && !valid)}
            placeholder="BUILD_DIR"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-value`}>Value</Label>
          <Textarea
            id={`${id}-value`}
            value={value}
            onChange={(event) => setValue(event.currentTarget.value)}
            rows={1}
            autoComplete="off"
            className="min-h-9 font-mono"
          />
        </div>
      </div>
      {key && !valid ? (
        <p role="alert" className="text-xs text-destructive">
          Use a valid variable name. OpenDucktor and runtime control variables are reserved.
        </p>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!valid || disabled}
        className="justify-self-start"
        onClick={() => onSave({ [key]: { type: "set", value } }, clear)}
      >
        {source ? "Save runner variable" : "Save server variable"}
      </Button>
    </fieldset>
  );
}
