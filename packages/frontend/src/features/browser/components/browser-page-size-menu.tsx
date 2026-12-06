import {
  BROWSER_DESKTOP_VIEWPORT_WIDTH,
  BROWSER_VIEWPORT_HEIGHT,
  BROWSER_VIEWPORT_WIDTH,
  type BrowserViewport,
  sameBrowserViewport,
} from "@openducktor/contracts";
import {
  Check,
  Laptop,
  type LucideIcon,
  Monitor,
  PanelRight,
  Smartphone,
  Tablet,
} from "lucide-react";
import { type FormEvent, type ReactElement, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type PageSizePreset = {
  label: string;
  icon: LucideIcon;
  /** Null fits the page to the panel. */
  viewport: BrowserViewport | null;
};

const PAGE_SIZE_PRESETS: readonly PageSizePreset[] = [
  { label: "Fit panel", icon: PanelRight, viewport: null },
  { label: "Mobile", icon: Smartphone, viewport: { width: 390, height: 844 } },
  { label: "Tablet", icon: Tablet, viewport: { width: 768, height: 1024 } },
  {
    label: "Laptop",
    icon: Laptop,
    viewport: { width: BROWSER_DESKTOP_VIEWPORT_WIDTH, height: null },
  },
  { label: "Desktop", icon: Monitor, viewport: { width: 1920, height: null } },
];

/** The text of a page size, such as `1280` or `390 × 844`. */
export const browserViewportLabel = (viewport: BrowserViewport): string =>
  viewport.height === null ? `${viewport.width}` : `${viewport.width} × ${viewport.height}`;

/** The size column of a preset row. A free height follows the panel. */
const presetSizeText = (viewport: BrowserViewport | null): string => {
  if (viewport === null) return "Panel size";
  if (viewport.height === null) return `${viewport.width} × auto`;
  return browserViewportLabel(viewport);
};

const WIDTH_ERROR = `Enter a width from ${BROWSER_VIEWPORT_WIDTH.min} to ${BROWSER_VIEWPORT_WIDTH.max} px.`;
const HEIGHT_ERROR = `Enter a height from ${BROWSER_VIEWPORT_HEIGHT.min} to ${BROWSER_VIEWPORT_HEIGHT.max} px, or leave it empty.`;

/** A whole number of px inside `range`, or null for any other text. */
const parsePixels = (text: string, range: { min: number; max: number }): number | null => {
  const value = Number(text.trim());
  if (!Number.isInteger(value) || value < range.min || value > range.max) return null;
  return value;
};

/** The custom size of the form, or the message of its first invalid field. */
const parseCustomSize = (
  width: string,
  height: string,
): { viewport: BrowserViewport } | { error: string } => {
  const parsedWidth = parsePixels(width, BROWSER_VIEWPORT_WIDTH);
  if (parsedWidth === null) return { error: WIDTH_ERROR };
  if (height.trim() === "") return { viewport: { width: parsedWidth, height: null } };
  const parsedHeight = parsePixels(height, BROWSER_VIEWPORT_HEIGHT);
  if (parsedHeight === null) return { error: HEIGHT_ERROR };
  return { viewport: { width: parsedWidth, height: parsedHeight } };
};

export type BrowserPageSizeMenuProps = {
  viewport: BrowserViewport | null;
  /** Sets the page size. Null fits the page to the panel. */
  onChoose: (viewport: BrowserViewport | null) => void;
};

/**
 * The page size choices of a tab: a list of common sizes and a form for any other size. A size
 * that an agent set and that no preset has shows in the form.
 */
export function BrowserPageSizeMenu({
  viewport,
  onChoose,
}: BrowserPageSizeMenuProps): ReactElement {
  const formId = useId();
  const [width, setWidth] = useState(viewport ? `${viewport.width}` : "");
  const [height, setHeight] = useState(viewport?.height ? `${viewport.height}` : "");
  const [error, setError] = useState<string | null>(null);
  const errorId = `${formId}-error`;
  const hintId = `${formId}-hint`;

  const applyCustomSize = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const parsed = parseCustomSize(width, height);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    onChoose(parsed.viewport);
  };

  return (
    <section aria-label="Page size" className="flex flex-col gap-1 p-1">
      <h2 className="px-2 pt-1 text-xs font-medium text-foreground">Page size</h2>
      <ul aria-label="Common sizes" className="flex flex-col gap-0.5">
        {PAGE_SIZE_PRESETS.map((preset) => {
          const selected = sameBrowserViewport(preset.viewport, viewport);
          const Icon = preset.icon;
          return (
            <li key={preset.label}>
              <button
                type="button"
                aria-pressed={selected}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring",
                  selected && "bg-selected-surface hover:bg-selected-surface",
                )}
                onClick={() => onChoose(preset.viewport)}
              >
                <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{preset.label}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {presetSizeText(preset.viewport)}
                </span>
                <Check
                  className={cn("size-3.5 shrink-0", selected ? "text-foreground" : "invisible")}
                  aria-hidden="true"
                />
              </button>
            </li>
          );
        })}
      </ul>
      <form
        aria-label="Custom size"
        noValidate
        className="flex flex-col gap-1.5 border-t border-border px-2 pt-2 pb-1"
        onSubmit={applyCustomSize}
      >
        <h3 className="text-xs font-medium text-foreground">Custom size</h3>
        <div className="flex items-center gap-1.5">
          <SizeField
            label="Width"
            prefix="W"
            value={width}
            placeholder={`${BROWSER_DESKTOP_VIEWPORT_WIDTH}`}
            describedBy={error === null ? hintId : errorId}
            invalid={error === WIDTH_ERROR}
            onChange={(next) => {
              setWidth(next);
              setError(null);
            }}
          />
          <span aria-hidden="true" className="text-xs text-muted-foreground">
            ×
          </span>
          <SizeField
            label="Height"
            prefix="H"
            value={height}
            placeholder="Auto"
            describedBy={error === null ? hintId : errorId}
            invalid={error === HEIGHT_ERROR}
            onChange={(next) => {
              setHeight(next);
              setError(null);
            }}
          />
          <Button type="submit" size="sm" variant="outline" className="h-7 shrink-0 px-2.5">
            Apply
          </Button>
        </div>
        {error === null ? (
          <p id={hintId} className="text-[11px] leading-4 text-muted-foreground">
            An empty height follows the panel.
          </p>
        ) : (
          <p id={errorId} role="alert" className="text-[11px] leading-4 text-destructive">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

function SizeField({
  label,
  prefix,
  value,
  placeholder,
  describedBy,
  invalid,
  onChange,
}: {
  label: string;
  prefix: string;
  value: string;
  placeholder: string;
  describedBy: string;
  invalid: boolean;
  onChange: (value: string) => void;
}): ReactElement {
  return (
    <div
      className={cn(
        "flex h-7 min-w-0 flex-1 items-center overflow-hidden rounded-md border border-input bg-card shadow-sm transition-colors has-[input:focus-visible]:border-ring",
        invalid && "border-destructive",
      )}
    >
      <span
        aria-hidden="true"
        className="shrink-0 pl-2 text-[11px] font-medium text-muted-foreground"
      >
        {prefix}
      </span>
      <Input
        embedded
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        inputMode="numeric"
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        className="h-full min-w-0 px-1.5 text-xs tabular-nums"
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </div>
  );
}
