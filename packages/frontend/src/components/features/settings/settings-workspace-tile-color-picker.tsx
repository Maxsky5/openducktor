import { Pipette } from "lucide-react";
import {
  type ComponentProps,
  type CSSProperties,
  type ReactElement,
  useRef,
  useState,
} from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OptionCard, OptionCardMark } from "@/components/ui/option-card";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { RadioGroup } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import {
  WORKSPACE_TILE_PALETTE,
  graphemesOf,
  normalizeHexInput,
} from "@openducktor/frontend-core/workspaces/workspace-tile-appearance";
import { noColorTileClasses, tileColorFaceStyle } from "@/lib/workspace-tile-styles";

const HEX_ERROR_MESSAGE = "Enter a 6-digit RGB hex value, such as f08c00.";
const AUTOMATIC_VALUE = "automatic";
const CUSTOM_VALUE = "custom";
const ARROW_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
/** The face of a swatch without a color: the neutral tile, with an edge on the card surface. */
const NEUTRAL_FACE_CLASS_NAME = cn(noColorTileClasses(false), "border border-control-border");

const stripHash = (hex: string): string => hex.replace(/^#/, "");

const PALETTE_HEX_VALUES = new Set(WORKSPACE_TILE_PALETTE.map((entry) => entry.hex));

const isCustomColor = (hex: string | null): hex is string =>
  hex !== null && !PALETTE_HEX_VALUES.has(hex);

/** A palette swatch takes its hex as its radio value. */
const radioValueOf = (pickedColor: string | null): string => {
  if (pickedColor === null) return AUTOMATIC_VALUE;
  return isCustomColor(pickedColor) ? CUSTOM_VALUE : pickedColor;
};

type FaceAppearance = { style?: CSSProperties; className?: string };

/** The look of a color face: the color with a readable label, or the neutral tile. */
const faceAppearance = (color: string | null): FaceAppearance =>
  color ? { style: tileColorFaceStyle(color) } : { className: NEUTRAL_FACE_CLASS_NAME };

type TileColorSwatchProps = ComponentProps<typeof OptionCard> & {
  label: string;
  /** The color of the face, or `null` for the neutral tile. */
  faceColor: string | null;
  /** The text color of a neutral face. */
  faceClassName?: string;
};

/**
 * One swatch of the row: an `OptionCard`, so the border and the filled check mark the selection
 * and the ring marks the focus.
 */
function TileColorSwatch({
  label,
  faceColor,
  faceClassName,
  children,
  ...props
}: TileColorSwatchProps): ReactElement {
  const face = faceAppearance(faceColor);
  return (
    <OptionCard
      aria-label={label}
      title={label}
      className="relative rounded-[0.5625rem] border-2 border-transparent p-0.5 disabled:opacity-50 disabled:hover:border-transparent"
      {...props}
    >
      <span
        aria-hidden="true"
        style={face.style}
        className={cn(
          "flex size-6 items-center justify-center rounded-md shadow-sm",
          face.className,
          faceClassName,
        )}
      >
        {children}
      </span>
      <OptionCardMark className="absolute -top-1.5 -right-1.5 z-10 hidden ring-2 ring-card group-data-[state=checked]:flex" />
    </OptionCard>
  );
}

type CustomHexFormProps = {
  id: string;
  /** The remembered custom color, which the field shows when it opens. */
  initialColor: string | null;
  isDisabled: boolean;
  onApply: (color: string) => void;
  onDone: () => void;
};

/**
 * The hex field of the Custom popover. The popover unmounts it when it closes, so it starts from
 * the remembered color each time it opens.
 */
function CustomHexForm({
  id,
  initialColor,
  isDisabled,
  onApply,
  onDone,
}: CustomHexFormProps): ReactElement {
  const [hexInput, setHexInput] = useState(() => stripHash(initialColor ?? ""));
  const [hexError, setHexError] = useState<string | null>(null);
  const errorId = `${id}-error`;
  const typedFace = faceAppearance(normalizeHexInput(hexInput));

  const applyHexInput = (
    raw: string,
    { reportIncomplete }: { reportIncomplete: boolean },
  ): void => {
    setHexInput(raw);
    const candidate = stripHash(raw.trim());
    if (candidate.length === 0) {
      setHexError(null);
      return;
    }
    const normalized = normalizeHexInput(raw);
    if (normalized) {
      setHexError(null);
      onApply(normalized);
      return;
    }
    // A character that is not hex, or a value longer than 6 digits, can never become valid, so its
    // error shows at once. An incomplete value shows its error only when the user leaves it.
    const cannotBecomeValid = /[^0-9a-f]/i.test(candidate) || candidate.length >= 6;
    setHexError(reportIncomplete || cannotBecomeValid ? HEX_ERROR_MESSAGE : null);
  };

  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>Hex color</Label>
      <div className="flex items-center gap-2">
        <div className="flex h-9 min-w-0 flex-1 items-center rounded-md border border-field-border bg-card shadow-sm transition-colors has-[input:focus-visible]:border-ring has-[input[aria-invalid=true]]:border-destructive-border">
          <span aria-hidden="true" className="pl-3 font-mono text-sm text-muted-foreground">
            #
          </span>
          <Input
            embedded
            id={id}
            className="h-full min-w-0 pr-3 pl-1 font-mono"
            value={hexInput}
            placeholder="f08c00"
            spellCheck={false}
            autoComplete="off"
            maxLength={7}
            disabled={isDisabled}
            aria-invalid={hexError !== null}
            aria-describedby={hexError ? errorId : undefined}
            onChange={(event) => {
              applyHexInput(event.currentTarget.value, { reportIncomplete: false });
            }}
            onBlur={(event) => {
              applyHexInput(event.currentTarget.value, { reportIncomplete: true });
            }}
            onKeyDown={(event) => {
              // Tab stays in the popover, so Enter confirms the value and closes it.
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (normalizeHexInput(event.currentTarget.value)) onDone();
              else applyHexInput(event.currentTarget.value, { reportIncomplete: true });
            }}
          />
        </div>
        <span
          aria-hidden="true"
          style={typedFace.style}
          className={cn("size-9 shrink-0 rounded-md shadow-sm", typedFace.className)}
        />
      </div>
      {hexError ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {hexError}
        </p>
      ) : null}
    </div>
  );
}

type WorkspaceTileColorPickerProps = {
  idPrefix: string;
  /** The color the user picked, or `null` for the automatic neutral tile. */
  pickedColor: string | null;
  /** The saved color of the workspace. A saved color outside the palette stays on Custom. */
  savedColor: string | null;
  /** The text that the tile shows, for the face of the Automatic swatch. */
  tileLabel: string;
  isDisabled: boolean;
  "aria-labelledby": string;
  "aria-describedby": string;
  onChangeTileColor: (nextTileColor: string | null) => void;
};

/**
 * The tile color control: Automatic, the curated hues, and a Custom swatch that opens a hex field.
 * One radio group, so arrow keys move between the swatches and the row has one tab stop.
 */
export function WorkspaceTileColorPicker({
  idPrefix,
  pickedColor,
  savedColor,
  tileLabel,
  isDisabled,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  onChangeTileColor,
}: WorkspaceTileColorPickerProps): ReactElement {
  // The last color outside the palette. It stays on the Custom swatch after the user picks a hue,
  // so a press on Custom brings it back. The card mounts again when the user comes back to the
  // section, so a saved custom color is the start value when a hue is picked.
  const [customColor, setCustomColor] = useState<string | null>(
    () => [pickedColor, savedColor].find(isCustomColor) ?? null,
  );
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
  const [isCustomOpen, setIsCustomOpen] = useState(false);
  const customSwatchRef = useRef<HTMLButtonElement>(null);
  // Radix checks a radio that the arrow keys focus with a synthetic click. That click must not open
  // the popover, so only a press, Space, or Enter on the Custom swatch opens it.
  const isArrowNavigation = useRef(false);

  const openCustom = (): void => {
    // A popover in a dialog must render in the dialog, or the dialog takes it as outside and closes.
    setPortalContainer(
      customSwatchRef.current?.closest<HTMLElement>("[data-slot='dialog-content']") ?? null,
    );
    setIsCustomOpen(true);
  };

  const applyCustomColor = (color: string): void => {
    if (isCustomColor(color)) setCustomColor(color);
    onChangeTileColor(color);
  };

  return (
    <Popover open={isCustomOpen} onOpenChange={setIsCustomOpen}>
      <RadioGroup
        className="flex flex-wrap items-center gap-1"
        value={radioValueOf(pickedColor)}
        disabled={isDisabled}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        onKeyDown={(event) => {
          isArrowNavigation.current = ARROW_KEYS.has(event.key);
        }}
        onKeyUp={() => {
          isArrowNavigation.current = false;
        }}
        onValueChange={(value) => {
          // Custom applies the remembered color. Without one, the hex field sets it.
          if (value === CUSTOM_VALUE) {
            if (customColor) onChangeTileColor(customColor);
            return;
          }
          onChangeTileColor(value === AUTOMATIC_VALUE ? null : value);
        }}
      >
        <TileColorSwatch
          value={AUTOMATIC_VALUE}
          label="Automatic"
          faceColor={null}
          faceClassName="text-foreground"
        >
          {/* The face is too small for 3 characters, so it shows the first one. The preview tile
              above the row shows the full label. */}
          <span className="text-xs font-semibold leading-none">{graphemesOf(tileLabel)[0]}</span>
        </TileColorSwatch>

        {WORKSPACE_TILE_PALETTE.map((entry) => (
          <TileColorSwatch
            key={entry.id}
            value={entry.hex}
            label={entry.label}
            faceColor={entry.hex}
          />
        ))}

        <PopoverAnchor asChild>
          <TileColorSwatch
            ref={customSwatchRef}
            value={CUSTOM_VALUE}
            label={customColor ? `Custom (${customColor})` : "Custom"}
            aria-haspopup="dialog"
            aria-expanded={isCustomOpen}
            faceColor={customColor}
            faceClassName="text-muted-foreground"
            onClick={() => {
              if (isArrowNavigation.current) return;
              if (isCustomOpen) setIsCustomOpen(false);
              else openCustom();
            }}
            onKeyDown={(event) => {
              // A radio ignores Enter, so Enter opens the hex field here.
              if (event.key === "Enter") openCustom();
            }}
          >
            <Pipette className="size-3" aria-hidden="true" />
          </TileColorSwatch>
        </PopoverAnchor>
      </RadioGroup>

      <PopoverContent
        portalContainer={portalContainer}
        align="end"
        aria-label="Custom tile color"
        className="w-64 p-3"
        onInteractOutside={(event) => {
          // A press on the Custom swatch toggles the popover in its own click handler.
          if (event.target instanceof Node && customSwatchRef.current?.contains(event.target)) {
            event.preventDefault();
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          customSwatchRef.current?.focus();
        }}
      >
        <CustomHexForm
          id={`${idPrefix}-tile-color-hex`}
          initialColor={customColor}
          isDisabled={isDisabled}
          onApply={applyCustomColor}
          onDone={() => setIsCustomOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}
