import type { AgentAssetOptionValue } from "@openducktor/contracts";
import { type ReactElement, useId } from "react";
import { Combobox, type ComboboxGroup, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { listFromText, listText, type OptionField } from "./native-option-fields";

const INPUT_CLASS_NAME = "font-mono placeholder:font-sans";

/** The choice of a select that leaves the default. Claude names one of its values `default`. */
const DEFAULT_CHOICE = "(default)";

type OptionChange = (value: AgentAssetOptionValue | undefined) => void;

type ControlProps = {
  field: OptionField;
  /** The value that applies when the option is not set, as the control shows it. */
  fallback: string | null;
  /** True while the option has no effect, because another option lacks the value it needs. */
  disabled: boolean;
  /** The models of the runtime, for a field that picks one. */
  models: readonly ComboboxOption[];
  value: AgentAssetOptionValue | undefined;
  labelId: string;
  descriptionId: string;
  onChange: OptionChange;
};

const defaultLabel = (fallback: string | null, choices: readonly ComboboxOption[]) => {
  const label = choices.find((choice) => choice.value === fallback)?.label ?? fallback;
  return label ? `Default (${label})` : "Default";
};

/** A select of the values of an option, with the default first. */
function SelectControl({
  fallback,
  disabled,
  value,
  labelId,
  descriptionId,
  onChange,
  choices,
  groups,
  fromChoice,
}: ControlProps & {
  choices: readonly ComboboxOption[];
  /** The choices in groups with headings, which the select shows after the default. */
  groups?: readonly ComboboxGroup[];
  fromChoice: (choice: string) => AgentAssetOptionValue;
}): ReactElement {
  const current = value === undefined ? DEFAULT_CHOICE : String(value);
  const known = choices.some((choice) => choice.value === current);
  const first = [
    {
      value: DEFAULT_CHOICE,
      label: defaultLabel(fallback, choices),
    },
    // A value that the file holds outside the known values, such as an integer effort.
    ...(known || value === undefined ? [] : [{ value: current, label: current }]),
  ];
  return (
    <Combobox
      value={current}
      options={[...first, ...choices]}
      {...(groups ? { groups: [{ label: "", options: first }, ...groups] } : {})}
      searchable={choices.length > 8}
      disabled={disabled}
      triggerAriaLabelledBy={labelId}
      triggerAriaDescribedBy={descriptionId}
      onValueChange={(next) => onChange(next === DEFAULT_CHOICE ? undefined : fromChoice(next))}
    />
  );
}

/** A model alias, such as `sonnet` for the latest Sonnet model. */
const aliasChoice = (alias: string): ComboboxOption => ({
  value: alias,
  label: alias,
  secondaryLabel:
    alias === "inherit"
      ? "Same as the session"
      : `Latest ${alias.charAt(0).toUpperCase()}${alias.slice(1)}`,
});

const BOOLEAN_CHOICES: ComboboxOption[] = [
  { value: "true", label: "On", secondaryLabel: "true" },
  { value: "false", label: "Off", secondaryLabel: "false" },
];

/** A text field, with the default as its placeholder and the unit of a number at its end. */
function TextControl({
  field,
  fallback,
  disabled,
  value,
  labelId,
  descriptionId,
  onChange,
}: ControlProps): ReactElement {
  const listId = useId();
  const { unit } = field;
  const placeholder = fallback ? `Default (${fallback})` : "Default";
  const common = {
    disabled,
    "aria-labelledby": labelId,
    "aria-describedby": descriptionId,
    className: INPUT_CLASS_NAME,
    placeholder,
  };
  if (field.type === "number") {
    return (
      <div className="relative">
        <Input
          {...common}
          type="number"
          className={unit ? `${INPUT_CLASS_NAME} pr-12` : INPUT_CLASS_NAME}
          defaultValue={value === undefined ? "" : String(value)}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (event.target.value === "") onChange(undefined);
            else if (Number.isFinite(next)) onChange(next);
          }}
        />
        {unit ? (
          <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
            {unit}
          </span>
        ) : null}
      </div>
    );
  }
  if (field.type === "string_list") {
    return (
      <Textarea
        {...common}
        rows={1}
        className={cn(INPUT_CLASS_NAME, "field-sizing-content min-h-9 max-h-32 resize-none py-2")}
        placeholder={`${placeholder} · comma-separated`}
        defaultValue={value === undefined ? "" : listText(value)}
        onChange={(event) => {
          const items = listFromText(event.target.value);
          onChange(items.length > 0 ? items : undefined);
        }}
      />
    );
  }
  return (
    <>
      <Input
        {...common}
        list={field.values.length > 0 ? listId : undefined}
        value={value === undefined ? "" : String(value)}
        onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.value)}
      />
      {field.values.length > 0 ? (
        <datalist id={listId}>
          {field.values.map((choice) => (
            <option key={choice} value={choice} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

/** The control of one option, by the type of its value. An empty control leaves the default. */
export function OptionControl(props: ControlProps): ReactElement {
  const { field } = props;
  if (field.type === "boolean") {
    // A runtime that acts only on `false` gets no On choice.
    const choices =
      field.values.length > 0
        ? BOOLEAN_CHOICES.filter((choice) => field.values.includes(choice.value))
        : BOOLEAN_CHOICES;
    return <SelectControl {...props} choices={choices} fromChoice={(next) => next === "true"} />;
  }
  if (field.models && props.models.length > 0) {
    const aliases = field.values.map(aliasChoice);
    const models = [...props.models];
    return (
      <SelectControl
        {...props}
        choices={[...aliases, ...models]}
        groups={[
          { label: "Aliases", options: aliases },
          { label: "Models", options: models },
        ]}
        fromChoice={(next) => next}
      />
    );
  }
  if (field.type === "enum") {
    return (
      <SelectControl
        {...props}
        choices={field.values.map((choice) => ({ value: choice, label: choice }))}
        fromChoice={(next) => next}
      />
    );
  }
  return <TextControl {...props} />;
}
