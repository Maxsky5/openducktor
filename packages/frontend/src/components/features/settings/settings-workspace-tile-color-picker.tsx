import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { Check } from "lucide-react";
import { type ComponentProps, type ReactElement, type ReactNode, useRef, useState } from "react";
import { RadioGroup } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import {
  WORKSPACE_TILE_PALETTE,
  normalizeHexInput,
  tileForegroundColor,
} from "@openducktor/frontend-core/workspaces/workspace-tile-appearance";

const AUTOMATIC_VALUE = "automatic";
const CUSTOM_VALUE = "custom";
const ARROW_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
/** The start color of the system picker when the workspace has no custom color yet. */
const CUSTOM_START_COLOR = "#808080";
/** The face of the Custom choice before it has a color: the hue circle of a color picker. */
const SPECTRUM_BACKGROUND =
  "conic-gradient(from 180deg, #ef4444, #f59e0b, #22c55e, #14b8a6, #3b82f6, #7c3aed, #d946ef, #ef4444)";

const PALETTE_HEX_VALUES = new Set(WORKSPACE_TILE_PALETTE.map((entry) => entry.hex));

const isCustomColor = (hex: string | null): hex is string =>
  hex !== null && !PALETTE_HEX_VALUES.has(hex);

/** A palette dot takes its hex as its radio value. */
const radioValueOf = (pickedColor: string | null): string => {
  if (pickedColor === null) return AUTOMATIC_VALUE;
  return isCustomColor(pickedColor) ? CUSTOM_VALUE : pickedColor;
};

/**
 * The ring marks the selection and the outline marks the focus, so a focused choice never reads as
 * a selected one.
 */
const CHOICE_CLASS_NAME = cn(
  "group relative inline-flex shrink-0 items-center outline-none transition-shadow",
  "data-[state=checked]:ring-2 data-[state=checked]:ring-primary-emphasis data-[state=checked]:ring-offset-2 data-[state=checked]:ring-offset-card",
  "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-4 focus-visible:outline-ring",
  "disabled:cursor-not-allowed disabled:opacity-50",
);

/** A color dot of the palette, with a check in the color of a readable label when it is picked. */
function ColorDot({ hex, label }: { hex: string; label: string }): ReactElement {
  return (
    <RadioGroupPrimitive.Item
      value={hex}
      aria-label={label}
      title={label}
      className={cn(CHOICE_CLASS_NAME, "size-6 justify-center rounded-full shadow-sm")}
      style={{ backgroundColor: hex, color: tileForegroundColor(hex) }}
    >
      <Check
        aria-hidden="true"
        strokeWidth={3}
        className="size-3.5 opacity-0 group-data-[state=checked]:opacity-100"
      />
    </RadioGroupPrimitive.Item>
  );
}

/** A choice with a word, such as Automatic and Custom. */
function TextChoice({
  children,
  className,
  ...props
}: ComponentProps<typeof RadioGroupPrimitive.Item> & { children: ReactNode }): ReactElement {
  return (
    <RadioGroupPrimitive.Item
      className={cn(
        CHOICE_CLASS_NAME,
        "h-6 gap-1.5 rounded-full border border-control-border bg-card px-2.5 text-xs font-medium text-foreground",
        "data-[state=unchecked]:hover:border-option-hover-border",
        className,
      )}
      {...props}
    >
      {children}
    </RadioGroupPrimitive.Item>
  );
}

type WorkspaceTileColorPickerProps = {
  /** The color the user picked, or `null` for the automatic neutral tile. */
  pickedColor: string | null;
  /** The saved color of the workspace. A saved color outside the palette stays on Custom. */
  savedColor: string | null;
  isDisabled: boolean;
  "aria-labelledby": string;
  onChangeTileColor: (nextTileColor: string | null) => void;
};

/**
 * The tile color control: Automatic, the palette, and Custom, which opens the color picker of the
 * system. One radio group, so arrow keys move between the choices and the row has one tab stop.
 */
export function WorkspaceTileColorPicker({
  pickedColor,
  savedColor,
  isDisabled,
  "aria-labelledby": ariaLabelledBy,
  onChangeTileColor,
}: WorkspaceTileColorPickerProps): ReactElement {
  // The last color outside the palette. It stays on Custom after the user picks a palette color,
  // so Custom brings it back. The section mounts again when the user comes back to it, so a saved
  // custom color is the start value.
  const [customColor, setCustomColor] = useState<string | null>(
    () => [pickedColor, savedColor].find(isCustomColor) ?? null,
  );
  const colorInputRef = useRef<HTMLInputElement>(null);
  // Radix checks a radio that the arrow keys focus with a synthetic click. That click must not open
  // the picker, so only a press, Space, or Enter on Custom opens it.
  const isArrowNavigation = useRef(false);

  const openSystemPicker = (): void => {
    const input = colorInputRef.current;
    if (!input) return;
    input.value = customColor ?? CUSTOM_START_COLOR;
    input.showPicker();
  };

  return (
    <RadioGroup
      className="flex flex-wrap items-center gap-2.5"
      value={radioValueOf(pickedColor)}
      disabled={isDisabled}
      aria-labelledby={ariaLabelledBy}
      onKeyDown={(event) => {
        isArrowNavigation.current = ARROW_KEYS.has(event.key);
      }}
      onKeyUp={() => {
        isArrowNavigation.current = false;
      }}
      onValueChange={(value) => {
        // Custom applies the remembered color. Without one, the picker sets it.
        if (value === CUSTOM_VALUE) {
          if (customColor) onChangeTileColor(customColor);
          return;
        }
        onChangeTileColor(value === AUTOMATIC_VALUE ? null : value);
      }}
    >
      <TextChoice value={AUTOMATIC_VALUE}>Automatic</TextChoice>

      {WORKSPACE_TILE_PALETTE.map((entry) => (
        <ColorDot key={entry.id} hex={entry.hex} label={entry.label} />
      ))}

      <span className="relative inline-flex">
        <TextChoice
          value={CUSTOM_VALUE}
          aria-label={customColor ? `Custom color ${customColor}` : "Custom color"}
          aria-haspopup="dialog"
          className="pl-1"
          onClick={() => {
            if (!isArrowNavigation.current) openSystemPicker();
          }}
          onKeyDown={(event) => {
            // A radio ignores Enter, so Enter opens the picker here.
            if (event.key === "Enter") openSystemPicker();
          }}
        >
          <span
            aria-hidden="true"
            className="size-4 rounded-full shadow-sm ring-1 ring-inset ring-border"
            style={{ background: customColor ?? SPECTRUM_BACKGROUND }}
          />
          Custom
        </TextChoice>
        {/* The system picker opens under its input, so the input sits under the Custom choice. */}
        <input
          ref={colorInputRef}
          type="color"
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 left-0 size-px opacity-0"
          onChange={(event) => {
            const color = normalizeHexInput(event.currentTarget.value);
            if (!color) return;
            if (isCustomColor(color)) setCustomColor(color);
            onChangeTileColor(color);
          }}
        />
      </span>
    </RadioGroup>
  );
}
