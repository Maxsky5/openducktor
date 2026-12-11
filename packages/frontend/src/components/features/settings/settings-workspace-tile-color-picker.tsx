import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { Check } from "lucide-react";
import { type ReactElement, useId, useRef, useState } from "react";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup } from "@/components/ui/radio-group";
import { SelectFieldTrigger } from "@/components/ui/select-field-trigger";
import { cn } from "@/lib/utils";
import {
  WORKSPACE_TILE_PALETTE,
  parseHexInput,
  tileColorChoiceOf,
  tileForegroundColor,
} from "@openducktor/frontend-core/workspaces/workspace-tile-appearance";

const NO_COLOR_VALUE = "none";
/** The radio value of a color outside the palette: no swatch is checked. */
const CUSTOM_VALUE = "custom";
/** The start color of the system picker when the tile has no custom color. */
const CUSTOM_START_COLOR = "#808080";
const ARROW_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
const RAINBOW_CLASS_NAME =
  "bg-[conic-gradient(from_180deg,#ef4444,#f59e0b,#22c55e,#14b8a6,#3b82f6,#7c3aed,#d946ef,#ef4444)]";

/** The checked radio of the popover and the name on the field. */
type ChoiceView = { radioValue: string; name: string };

/** The view of each kind of color. */
const choiceView = (pickedColor: string | null): ChoiceView => {
  const choice = tileColorChoiceOf(pickedColor);
  switch (choice.kind) {
    case "none":
      return { radioValue: NO_COLOR_VALUE, name: "No color" };
    case "palette":
      return { radioValue: choice.entry.hex, name: choice.entry.label };
    case "custom":
      return { radioValue: CUSTOM_VALUE, name: choice.hex };
  }
};

/** The hex value of a custom color, or null for no color and a palette color. */
const customColorOf = (pickedColor: string | null): string | null => {
  const choice = tileColorChoiceOf(pickedColor);
  return choice.kind === "custom" ? choice.hex : null;
};

/** The hex value that a draft sets, or null when the draft is not a full value. */
const hexOfDraft = (draft: string): string | null => {
  const input = parseHexInput(draft);
  return input.kind === "valid" ? input.hex : null;
};

/** A square of a tile color. */
function ColorSwatch({ hex, className }: { hex: string; className: string }): ReactElement {
  return (
    <span
      aria-hidden="true"
      className={cn("shrink-0 shadow-xs ring-1 ring-inset ring-foreground/10", className)}
      style={{ backgroundColor: hex }}
    />
  );
}

/** The check of the picked swatch, in a color that reads on the swatch. */
function SwatchCheck({ hex, className }: { hex: string; className?: string }): ReactElement {
  return (
    <Check
      aria-hidden="true"
      strokeWidth={3}
      className={cn("pointer-events-none col-start-1 row-start-1 size-3.5", className)}
      style={{ color: tileForegroundColor(hex) }}
    />
  );
}

/** A swatch of the palette grid. */
function SwatchItem({ label, hex }: { label: string; hex: string }): ReactElement {
  return (
    <RadioGroupPrimitive.Item
      value={hex}
      aria-label={label}
      title={label}
      className={cn(
        "group grid size-9 place-items-center rounded-md outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover",
      )}
    >
      <ColorSwatch
        hex={hex}
        className="col-start-1 row-start-1 size-9 rounded-md group-hover:ring-2 group-hover:ring-option-hover-border"
      />
      <SwatchCheck hex={hex} className="opacity-0 group-data-[state=checked]:opacity-100" />
    </RadioGroupPrimitive.Item>
  );
}

/** The hex field of a custom color. A full value applies at once. */
function HexField({
  pickedColor,
  onChangeTileColor,
}: {
  pickedColor: string | null;
  onChangeTileColor: (nextTileColor: string) => void;
}): ReactElement {
  const errorId = useId();
  const [draft, setDraft] = useState(() => customColorOf(pickedColor) ?? "");
  // A new color from outside the field, such as a swatch or the system picker, replaces the text.
  // The text stays when it already sets that color, also when it names a palette color.
  const [shownColor, setShownColor] = useState(pickedColor);
  if (pickedColor !== shownColor) {
    setShownColor(pickedColor);
    if (hexOfDraft(draft) !== pickedColor) setDraft(customColorOf(pickedColor) ?? "");
  }
  // A wrong character or a seventh digit is wrong at once. A short value is wrong only after the
  // user leaves the field, so the error does not show while the user types.
  const [hasLeftField, setHasLeftField] = useState(false);
  const input = parseHexInput(draft);
  const isInvalid = input.kind === "invalid" || (input.kind === "partial" && hasLeftField);

  return (
    <div className="grid min-w-0 flex-1 gap-1">
      <Input
        aria-label="Hex color"
        size={1}
        aria-invalid={isInvalid}
        aria-describedby={isInvalid ? errorId : undefined}
        className="aria-invalid:border-destructive-border"
        placeholder="#RRGGBB"
        maxLength={8}
        spellCheck={false}
        value={draft}
        onBlur={() => setHasLeftField(true)}
        onChange={(event) => {
          const nextDraft = event.currentTarget.value;
          setHasLeftField(false);
          setDraft(nextDraft);
          const color = hexOfDraft(nextDraft);
          if (color) onChangeTileColor(color);
        }}
      />
      {isInvalid ? (
        <p id={errorId} className="text-xs text-destructive-muted">
          Type 6 hex digits, such as #f08c00.
        </p>
      ) : null}
    </div>
  );
}

/** The system color picker behind a swatch, and the hex field. */
function CustomColorFields({
  pickedColor,
  onChangeTileColor,
}: {
  pickedColor: string | null;
  onChangeTileColor: (nextTileColor: string) => void;
}): ReactElement {
  const customColor = customColorOf(pickedColor);
  return (
    <div className="grid gap-2 border-t border-border pt-3">
      <p className="text-xs font-medium text-muted-foreground">Custom color</p>
      <div className="flex items-start gap-2">
        {/* The rainbow marks the color picker of the system. The color input covers the swatch,
            so a click on the swatch opens that picker. */}
        <span
          className={cn(
            "group relative grid size-9 shrink-0 place-items-center rounded-md",
            "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-popover",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "col-start-1 row-start-1 size-9 rounded-md shadow-xs ring-1 ring-inset ring-foreground/10 group-hover:ring-2 group-hover:ring-option-hover-border",
              customColor === null && RAINBOW_CLASS_NAME,
            )}
            style={customColor === null ? undefined : { backgroundColor: customColor }}
          />
          {customColor === null ? null : <SwatchCheck hex={customColor} />}
          <input
            type="color"
            aria-label="Pick a custom color"
            title="Pick a custom color"
            className="absolute inset-0 size-full cursor-pointer opacity-0"
            value={customColor ?? CUSTOM_START_COLOR}
            onChange={(event) => {
              const color = hexOfDraft(event.currentTarget.value);
              if (color) onChangeTileColor(color);
            }}
          />
        </span>
        <HexField pickedColor={pickedColor} onChangeTileColor={onChangeTileColor} />
      </div>
    </div>
  );
}

type WorkspaceTileColorPickerProps = {
  /** The color the user picked, or `null` for the neutral tile. */
  pickedColor: string | null;
  /** The workspace name and letters, which the tiles of the field and of No color show. */
  workspaceName: string;
  abbreviation: string | null;
  isDisabled: boolean;
  "aria-labelledby": string;
  "aria-describedby"?: string;
  onChangeTileColor: (nextTileColor: string | null) => void;
};

/**
 * The tile color select: a field that shows the color, and a popover with No color, the palette,
 * and a custom color from the system picker or a hex value.
 */
export function WorkspaceTileColorPicker({
  pickedColor,
  workspaceName,
  abbreviation,
  isDisabled,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  onChangeTileColor,
}: WorkspaceTileColorPickerProps): ReactElement {
  const valueId = useId();
  const [isOpen, setIsOpen] = useState(false);
  // Arrow keys check each swatch they reach, so the tile previews it. Only a click, Space, or Enter
  // closes the popover.
  const isArrowNavigation = useRef(false);
  const view = choiceView(pickedColor);
  // These small tiles show the letters, not the repository image, so the color stays visible.
  const tile = { workspaceName, abbreviation, iconDataUrl: null };
  const neutralTile = <WorkspaceTile size="xs" workspace={{ ...tile, tileColor: null }} />;

  return (
    // Modal keeps the focus in the popover, so Tab and Shift+Tab stay on its controls and Escape
    // returns the focus to the field.
    <Popover modal open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        <SelectFieldTrigger
          disabled={isDisabled}
          aria-labelledby={`${ariaLabelledBy} ${valueId}`}
          aria-describedby={ariaDescribedBy}
        >
          <span className="flex min-w-0 items-center gap-2">
            <WorkspaceTile size="xs" workspace={{ ...tile, tileColor: pickedColor }} />
            <span id={valueId} className="truncate">
              {view.name}
            </span>
          </span>
        </SelectFieldTrigger>
      </PopoverTrigger>
      <PopoverContent aria-labelledby={ariaLabelledBy} className="grid w-auto gap-3 p-3">
        <RadioGroup
          className="grid grid-cols-[repeat(5,2.25rem)] gap-2"
          aria-labelledby={ariaLabelledBy}
          value={view.radioValue}
          onKeyDown={(event) => {
            isArrowNavigation.current = ARROW_KEYS.has(event.key);
            if (event.key === "Enter") setIsOpen(false);
          }}
          onKeyUp={() => {
            isArrowNavigation.current = false;
          }}
          onValueChange={(value) => {
            onChangeTileColor(value === NO_COLOR_VALUE ? null : value);
          }}
          onClick={(event) => {
            // A click or Space confirms the color, also the checked one, which changes no value.
            // The arrow keys check a swatch with a click too, and that click keeps the popover open.
            const isChoice =
              event.target instanceof Element && event.target.closest('[role="radio"]');
            if (isChoice && !isArrowNavigation.current) setIsOpen(false);
          }}
        >
          <RadioGroupPrimitive.Item
            value={NO_COLOR_VALUE}
            aria-label="No color"
            className={cn(
              "group col-span-5 -mx-1.5 flex h-9 items-center gap-2 justify-self-stretch rounded-md px-1.5 text-sm text-foreground outline-none hover:bg-accent",
              "focus-visible:ring-2 focus-visible:ring-ring",
            )}
          >
            {neutralTile}
            No color
            <Check
              aria-hidden="true"
              className="ml-auto size-4 text-primary-emphasis opacity-0 group-data-[state=checked]:opacity-100"
            />
          </RadioGroupPrimitive.Item>
          {WORKSPACE_TILE_PALETTE.map((entry) => (
            <SwatchItem key={entry.id} label={entry.label} hex={entry.hex} />
          ))}
        </RadioGroup>
        <CustomColorFields pickedColor={pickedColor} onChangeTileColor={onChangeTileColor} />
      </PopoverContent>
    </Popover>
  );
}
