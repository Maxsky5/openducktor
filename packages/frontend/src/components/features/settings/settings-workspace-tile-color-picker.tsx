import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { Pipette } from "lucide-react";
import {
  type ComponentProps,
  type CSSProperties,
  type ReactElement,
  useRef,
  useState,
} from "react";
import { Label } from "@/components/ui/label";
import { OptionCardMark } from "@/components/ui/option-card";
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

const paletteEntryOf = (hex: string | null) =>
  hex === null ? undefined : WORKSPACE_TILE_PALETTE.find((entry) => entry.hex === hex);

const isCustomColor = (hex: string | null): hex is string =>
  hex !== null && paletteEntryOf(hex) === undefined;

const radioValueOf = (pickedColor: string | null): string => {
  if (pickedColor === null) return AUTOMATIC_VALUE;
  return paletteEntryOf(pickedColor)?.id ?? CUSTOM_VALUE;
};

type TileColorSwatchProps = ComponentProps<typeof RadioGroupPrimitive.Item> & {
  label: string;
  faceStyle?: CSSProperties | undefined;
  faceClassName?: string | undefined;
};

/**
 * One swatch of the row. The border and the filled check mark the selection and the ring marks
 * the focus, as on an `OptionCard`, so a focused swatch never reads as a selected one.
 */
function TileColorSwatch({
  label,
  faceStyle,
  faceClassName,
  children,
  ...props
}: TileColorSwatchProps): ReactElement {
  return (
    <RadioGroupPrimitive.Item
      aria-label={label}
      title={label}
      className={cn(
        "group relative rounded-[0.5625rem] border-2 border-transparent p-0.5 outline-none transition-colors",
        "data-[state=unchecked]:hover:border-option-hover-border",
        "data-[state=checked]:border-primary-emphasis focus-visible:ring-2 focus-visible:ring-ring",
        "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-transparent",
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        style={faceStyle}
        className={cn(
          "flex size-6 items-center justify-center rounded-md shadow-sm",
          faceClassName,
        )}
      >
        {children}
      </span>
      <OptionCardMark className="absolute -top-1.5 -right-1.5 z-10 hidden ring-2 ring-card group-data-[state=checked]:flex" />
    </RadioGroupPrimitive.Item>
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
  const [hexInput, setHexInput] = useState("");
  const [hexError, setHexError] = useState<string | null>(null);
  const customSwatchRef = useRef<HTMLButtonElement>(null);
  // Radix checks a radio that the arrow keys focus with a synthetic click. That click must not open
  // the popover, so only a press, Space, or Enter on the Custom swatch opens it.
  const isArrowNavigation = useRef(false);

  const hexFieldId = `${idPrefix}-tile-color-hex`;
  const hexErrorId = `${hexFieldId}-error`;
  const typedColor = normalizeHexInput(hexInput);

  const openCustom = (): void => {
    // A popover in a dialog must render in the dialog, or the dialog takes it as outside and closes.
    setPortalContainer(
      customSwatchRef.current?.closest<HTMLElement>("[data-slot='dialog-content']") ?? null,
    );
    setHexInput(stripHash(customColor ?? ""));
    setHexError(null);
    setIsCustomOpen(true);
  };

  const applyHexInput = (
    raw: string,
    { reportIncomplete }: { reportIncomplete: boolean },
  ): void => {
    setHexInput(raw);
    const candidateLength = stripHash(raw.trim()).length;
    if (candidateLength === 0) {
      setHexError(null);
      return;
    }
    const normalized = normalizeHexInput(raw);
    if (normalized) {
      setHexError(null);
      if (isCustomColor(normalized)) setCustomColor(normalized);
      onChangeTileColor(normalized);
      return;
    }
    // A character that is not hex can never become valid, so its error shows at once.
    const hasInvalidCharacter = /[^0-9a-f]/i.test(stripHash(raw.trim()));
    setHexError(
      reportIncomplete || hasInvalidCharacter || candidateLength >= 6 ? HEX_ERROR_MESSAGE : null,
    );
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
          if (value === AUTOMATIC_VALUE) onChangeTileColor(null);
          else if (value === CUSTOM_VALUE) {
            if (customColor) onChangeTileColor(customColor);
          } else {
            const entry = WORKSPACE_TILE_PALETTE.find((candidate) => candidate.id === value);
            if (entry) onChangeTileColor(entry.hex);
          }
        }}
      >
        <TileColorSwatch
          value={AUTOMATIC_VALUE}
          label="Automatic"
          faceClassName={cn(NEUTRAL_FACE_CLASS_NAME, "text-foreground")}
        >
          {/* The face is too small for 3 characters, so it shows the first one. The preview tile
              above the row shows the full label. */}
          <span className="text-xs font-semibold leading-none">{graphemesOf(tileLabel)[0]}</span>
        </TileColorSwatch>

        {WORKSPACE_TILE_PALETTE.map((entry) => (
          <TileColorSwatch
            key={entry.id}
            value={entry.id}
            label={entry.label}
            faceStyle={tileColorFaceStyle(entry.hex)}
          />
        ))}

        <PopoverAnchor asChild>
          <TileColorSwatch
            ref={customSwatchRef}
            value={CUSTOM_VALUE}
            label={customColor ? `Custom (${customColor})` : "Custom"}
            aria-haspopup="dialog"
            aria-expanded={isCustomOpen}
            faceStyle={customColor ? tileColorFaceStyle(customColor) : undefined}
            faceClassName={
              customColor ? undefined : cn(NEUTRAL_FACE_CLASS_NAME, "text-muted-foreground")
            }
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
        <div className="grid gap-2">
          <Label htmlFor={hexFieldId}>Hex color</Label>
          <div className="flex items-center gap-2">
            <div
              className={cn(
                "flex h-9 min-w-0 flex-1 items-center rounded-md border border-field-border bg-card shadow-sm transition-colors has-[input:focus-visible]:border-ring",
                hexError &&
                  "border-destructive-border has-[input:focus-visible]:border-destructive-border",
              )}
            >
              <span aria-hidden="true" className="pl-3 font-mono text-sm text-muted-foreground">
                #
              </span>
              <input
                id={hexFieldId}
                className="h-full w-full min-w-0 bg-transparent pr-3 pl-1 font-mono text-sm text-foreground outline-none placeholder:text-muted-foreground"
                value={hexInput}
                placeholder="f08c00"
                spellCheck={false}
                autoComplete="off"
                maxLength={7}
                aria-invalid={hexError !== null}
                aria-describedby={hexError ? hexErrorId : undefined}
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
                  if (normalizeHexInput(event.currentTarget.value)) setIsCustomOpen(false);
                  else applyHexInput(event.currentTarget.value, { reportIncomplete: true });
                }}
              />
            </div>
            <span
              aria-hidden="true"
              style={typedColor ? tileColorFaceStyle(typedColor) : undefined}
              className={cn(
                "size-9 shrink-0 rounded-md shadow-sm",
                !typedColor && NEUTRAL_FACE_CLASS_NAME,
              )}
            />
          </div>
          {hexError ? (
            <p id={hexErrorId} role="alert" className="text-xs text-destructive">
              {hexError}
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
