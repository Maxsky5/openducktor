import { Minus, Plus } from "lucide-react";
import { type ReactElement, useState } from "react";
import { Button } from "./button";
import { Input } from "./input";

type NumberInputProps = {
  /** The accessible name of the field. */
  label: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  "aria-describedby"?: string;
  onValueChange: (value: number) => void;
};

const STEP_BUTTON_CLASS_NAME = "h-full w-8 rounded-none text-muted-foreground";

/**
 * A whole number from `min` to `max`, with a button on each side that steps it. It reports only
 * values in the range. The field keeps the typed text until it loses the focus, so the user can
 * clear it and type another number.
 */
export function NumberInput({
  label,
  value,
  min,
  max,
  disabled = false,
  "aria-describedby": describedBy,
  onValueChange,
}: NumberInputProps): ReactElement {
  const [typedText, setTypedText] = useState<string | null>(null);
  const change = (next: number): void => {
    const allowed = Math.min(max, Math.max(min, Math.round(next)));
    if (allowed !== value) onValueChange(allowed);
  };
  const step = (by: number): void => {
    setTypedText(null);
    change(value + by);
  };
  // The arrow keys step the focused field, so the buttons stay out of the tab order.
  return (
    <div
      data-slot="number-input"
      className="inline-flex h-9 w-fit shrink-0 items-center overflow-hidden rounded-md border border-field-border bg-card shadow-sm transition-colors has-[input:focus-visible]:border-ring"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        tabIndex={-1}
        className={STEP_BUTTON_CLASS_NAME}
        disabled={disabled || value <= min}
        aria-label={`Decrease ${label}`}
        onClick={() => step(-1)}
      >
        <Minus aria-hidden="true" />
      </Button>
      <Input
        embedded
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={typedText ?? value}
        disabled={disabled}
        aria-label={label}
        aria-describedby={describedBy}
        className="h-full w-10 px-0 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        onChange={(event) => {
          const text = event.target.value;
          setTypedText(text);
          if (text !== "") change(Number(text));
        }}
        onBlur={() => setTypedText(null)}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        tabIndex={-1}
        className={STEP_BUTTON_CLASS_NAME}
        disabled={disabled || value >= max}
        aria-label={`Increase ${label}`}
        onClick={() => step(1)}
      >
        <Plus aria-hidden="true" />
      </Button>
    </div>
  );
}
