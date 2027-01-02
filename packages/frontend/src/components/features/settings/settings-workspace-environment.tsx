import {
  checkoutSource,
  useSaveWorkspaceSetting,
} from "@openducktor/frontend-core/queries/checkout-overrides";
import { checkoutSetupError } from "@openducktor/frontend-core/workspaces/checkout-setup";
import {
  type MachineEdits,
  type RepoSharedSettingsReview,
  workspaceEnvironmentSchema,
} from "@openducktor/contracts";
import { ChevronRight, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { useSettingsDialogFocus } from "./use-settings-dialog-focus";
import { useSettingsEditor } from "./use-settings-editor";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SettingsDialogForm } from "./settings-dialog-form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

type Variables = NonNullable<MachineEdits["environment"]>;
type EnvironmentTarget =
  | {
      environment: Record<string, string>;
      /** Changes the Settings draft. Save settings writes it. */
      onUpdate: (updater: (current: Record<string, string>) => Record<string, string>) => void;
    }
  | { runnerName: string | undefined; review: RepoSharedSettingsReview };

type VariableDialogProps = {
  description: string;
  disabled: boolean;
  saving: boolean;
  error: string | undefined;
  values: Record<string, string>;
  onSave: (edit: Variables, done: () => void) => void;
};

function applyEdits(current: Record<string, string>, edits: Variables) {
  const next = { ...current };
  for (const [name, edit] of Object.entries(edits)) {
    if (edit.type === "set") next[name] = edit.value;
    else delete next[name];
  }
  return next;
}

function variableError(name: string, value: string, duplicate: boolean) {
  if (duplicate) return "This variable already exists. Edit it in the list.";
  if (!name) return null;
  return (
    workspaceEnvironmentSchema.keyType.safeParse(name).error?.issues[0]?.message ??
    workspaceEnvironmentSchema.valueType.safeParse(value).error?.issues[0]?.message
  );
}

const variableScope = (target: EnvironmentProps["target"]): string => {
  if (!("review" in target)) return "Repository default. Do not enter secrets.";
  return target.runnerName
    ? `Applies only to ${target.runnerName}. Do not enter secrets.`
    : "Do not enter secrets.";
};

function VariableDialog({
  open,
  name,
  values,
  description,
  disabled,
  saving,
  error,
  onSave,
  onCloseAutoFocus,
  onClose,
}: VariableDialogProps & {
  open: boolean;
  name: string | null;
  onCloseAutoFocus: (event: Event) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [draftName, setDraftName] = useState(name ?? "");
  const [value, setValue] = useState(name ? (values[name] ?? "") : "");
  const key = draftName.trim();
  const invalid = variableError(key, value, !name && Object.hasOwn(values, key));
  const valid = key !== "" && !invalid;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !saving) onClose();
      }}
    >
      <SettingsDialogForm
        title={name ? "Edit variable" : "Add variable"}
        description={description}
        onCloseAutoFocus={onCloseAutoFocus}
        pending={saving}
        disabled={disabled}
        canSubmit={valid}
        error={error}
        submitLabel="Save variable"
        onSubmit={() => onSave({ [key]: { type: "set", value } }, onClose)}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={id}>Variable name</Label>
          <Input
            id={id}
            value={draftName}
            readOnly={name !== null || disabled}
            onChange={(event) => setDraftName(event.currentTarget.value)}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(invalid)}
            placeholder="BUILD_DIR"
            className="font-mono"
          />
          {invalid && (
            <p role="alert" className="text-xs text-destructive">
              {invalid}
            </p>
          )}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-value`}>Value</Label>
          <Textarea
            id={`${id}-value`}
            value={value}
            onChange={(event) => setValue(event.currentTarget.value)}
            readOnly={disabled}
            rows={2}
            autoComplete="off"
            spellCheck={false}
            className="min-h-16 font-mono"
          />
          <p className="text-xs text-muted-foreground">Leave blank to save an empty value.</p>
        </div>
      </SettingsDialogForm>
    </Dialog>
  );
}

type EnvironmentProps = {
  target: EnvironmentTarget;
  disabled: boolean;
  unavailable?: string | undefined;
};

const label = "Environment variables";

export function SettingsWorkspaceEnvironment(props: EnvironmentProps) {
  if ("review" in props.target) return <EnvironmentFields {...props} />;
  const count = Object.keys(props.target.environment).length;
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" className="group -ml-2 h-8 gap-1.5 px-2 text-sm">
          <ChevronRight className="size-4 text-muted-foreground group-data-[state=open]:rotate-90" />
          {label}
          {count > 0 && <span className="text-xs text-muted-foreground">({count})</span>}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">
        <EnvironmentFields {...props} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function EnvironmentFields({ target, disabled: locked, unavailable }: EnvironmentProps) {
  const mutation = useSaveWorkspaceSetting();
  const { reset, isPending: saving } = mutation;
  const disabled = locked || saving;
  const error = mutation.error ? checkoutSetupError(mutation.error) : undefined;
  const isRunnerValue = "review" in target;
  const values = "review" in target ? target.review.effective.environment : target.environment;
  const overrides =
    "review" in target ? (target.review.overrides.environment ?? {}) : target.environment;
  const onSave = (environment: Variables, onSuccess: () => void) => {
    if ("review" in target) {
      const { workspaceId, runnerId, repoPath } = target.review;
      mutation.mutate(
        { scope: { workspaceId, runnerId, repoPath }, overrides: { environment } },
        { onSuccess },
      );
    } else {
      target.onUpdate((current) => applyEdits(current, environment));
      onSuccess();
    }
  };
  const { trigger, onCloseAutoFocus } = useSettingsDialogFocus();
  const { editor, show, close } = useSettingsEditor<string | null>();
  const entries = Object.entries(values);
  const open = (button: HTMLButtonElement, key: string | null) => {
    trigger.current = button;
    reset();
    show(key);
  };
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-3">
      <legend className="sr-only">{label}</legend>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {isRunnerValue ? (
          <h4 className="text-sm font-medium">{label}</h4>
        ) : (
          <p className="min-w-48 flex-1 text-xs leading-relaxed text-muted-foreground">
            Applies to new terminals, repository actions and cleanup commands. Do not enter secrets.
          </p>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={(event) => open(event.currentTarget, null)}
        >
          <Plus />
          Add variable
        </Button>
      </div>
      {entries.length > 0 && (
        <ul className="min-w-0 divide-y divide-border rounded-lg border border-border">
          {entries.map(([variable, saved]) => {
            const overridden = Object.hasOwn(overrides, variable);
            return (
              <li key={variable} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2.5">
                <div className="grid min-w-0 flex-[1_1_10rem] gap-1">
                  <code className="select-text whitespace-pre-wrap break-all text-xs">
                    <span className="font-medium">{variable}</span>={saved || '""'}
                  </code>
                  {"review" in target && (
                    <span className="text-xs text-muted-foreground">
                      {checkoutSource(target.review, { name: "environment", entry: variable })}
                    </span>
                  )}
                </div>
                <div className="ml-auto flex shrink-0 items-center gap-2">
                  {overridden && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Clear ${variable} in ${label}`}
                      onClick={() => onSave({ [variable]: { type: "clear" } }, reset)}
                    >
                      {isRunnerValue ? <RotateCcw /> : <Trash2 />}{" "}
                      {isRunnerValue ? "Reset" : "Remove"}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={`Edit ${variable} in ${label}`}
                    onClick={(event) => open(event.currentTarget, variable)}
                  >
                    <Pencil /> {overridden ? "Edit" : "Customize"}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!editor && error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {editor && (
        <VariableDialog
          key={editor.key}
          onCloseAutoFocus={onCloseAutoFocus}
          description={variableScope(target)}
          values={values}
          disabled={disabled}
          saving={saving}
          error={unavailable ?? error}
          onSave={onSave}
          name={editor.value}
          open={editor.open}
          onClose={() => {
            reset();
            close();
          }}
        />
      )}
    </fieldset>
  );
}
