import { type ReactElement, useState } from "react";
import { effortLabel } from "@/lib/effort-label";
import { cn } from "@/lib/utils";

export function QuickEffort({
  modelName,
  variants,
  value,
  onSelect,
}: {
  modelName: string;
  variants: readonly string[];
  value: string | undefined;
  onSelect: (variant: string) => void;
}): ReactElement {
  const [preview, setPreview] = useState<string | null>(null);
  const current = value ? variants.indexOf(value) : -1;
  const previewIndex = preview ? variants.indexOf(preview) : -1;
  const active = previewIndex >= 0 ? previewIndex : Math.max(current, 0);
  return (
    <div
      role="group"
      aria-label={`Effort for ${modelName}`}
      className="sr-only col-start-3 row-start-1 flex items-center group-hover/model:not-sr-only group-has-[:focus-visible]/model:not-sr-only"
      onPointerLeave={() => setPreview(null)}
      onBlur={() => setPreview(null)}
    >
      <span
        aria-hidden="true"
        className="mr-2 hidden text-xs text-muted-foreground @[30rem]:inline"
      >
        {effortLabel(variants[active]!)}
      </span>
      {variants.map((variant, index) => (
        <button
          key={variant}
          type="button"
          aria-label={`${modelName}, ${effortLabel(variant)} effort`}
          aria-pressed={index === current}
          tabIndex={index === Math.max(current, 0) ? 0 : -1}
          className="flex h-8 w-3 items-end justify-center rounded-sm py-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onPointerEnter={() => setPreview(variant)}
          onFocus={() => setPreview(variant)}
          onKeyDown={(event) => {
            const button = event.currentTarget;
            if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
              event.preventDefault();
              const next =
                event.key === "ArrowRight"
                  ? button.nextElementSibling
                  : button.previousElementSibling;
              if (next instanceof HTMLButtonElement) next.focus();
            }
          }}
          onClick={() => onSelect(variant)}
        >
          <span
            aria-hidden="true"
            className={cn(
              "w-1 -translate-y-px rounded-full",
              index <= active ? "bg-foreground" : "bg-muted-foreground/30",
            )}
            style={{ height: `${50 + (index * 50) / (variants.length - 1)}%` }}
          />
        </button>
      ))}
    </div>
  );
}
