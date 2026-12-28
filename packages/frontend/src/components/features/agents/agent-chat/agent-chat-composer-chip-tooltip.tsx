import { type MouseEvent, type ReactElement, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { cn } from "@/lib/utils";

const COMPOSER_CHIP_TOOLTIP_OFFSET = 8;
const COMPOSER_CHIP_TOOLTIP_TOP_MINIMUM = 40;

type ComposerChipTooltipState = {
  text: string;
  left: number;
  top: number;
  side: "top" | "bottom";
};

const readComposerTooltipChipElement = (target: EventTarget | null): HTMLElement | null => {
  if (!(target instanceof Element)) {
    return null;
  }

  const chip = target.closest("[data-chip-tooltip]");
  return chip instanceof HTMLElement ? chip : null;
};

const readComposerChipTooltipState = (
  target: EventTarget | null,
): ComposerChipTooltipState | null => {
  const chip = readComposerTooltipChipElement(target);
  const text = chip?.dataset.chipTooltip;
  if (!chip || !text) {
    return null;
  }

  const chipBounds = chip.getBoundingClientRect();
  const side = chipBounds.top >= COMPOSER_CHIP_TOOLTIP_TOP_MINIMUM ? "top" : "bottom";

  return {
    text,
    left: chipBounds.left + chipBounds.width / 2,
    top:
      side === "top"
        ? chipBounds.top - COMPOSER_CHIP_TOOLTIP_OFFSET
        : chipBounds.bottom + COMPOSER_CHIP_TOOLTIP_OFFSET,
    side,
  };
};

/** The details of the hovered or focused editor chip. */
export function ComposerChipTooltip({
  tooltip,
}: {
  tooltip: ComposerChipTooltipState;
}): ReactElement {
  return createPortal(
    <div
      className={cn(
        "pointer-events-none fixed left-0 z-50",
        tooltip.side === "top" && "-translate-y-full",
      )}
      style={{ top: tooltip.top }}
    >
      <div
        data-page-occluder=""
        role="tooltip"
        className="w-max max-w-[min(20rem,calc(100vw-1rem))] rounded-md bg-foreground px-3 py-1.5 text-xs text-background text-balance wrap-anywhere shadow-sm"
        style={{ translate: `clamp(0.5rem, ${tooltip.left}px - 50%, 100vw - 100% - 0.5rem)` }}
      >
        {tooltip.text}
      </div>
      <div
        style={{ left: tooltip.left }}
        className={cn(
          "absolute size-2.5 -translate-x-1/2 rotate-45 bg-foreground",
          tooltip.side === "top" ? "bottom-0 translate-y-1/2" : "top-0 -translate-y-1/2",
        )}
      />
    </div>,
    document.body,
  );
}

/** Shows the tooltip of the chip under the pointer. A resize or a scroll hides it. */
export const useComposerChipTooltip = () => {
  const [tooltip, setTooltip] = useState<ComposerChipTooltipState | null>(null);
  useOnSessionViewHide(() => setTooltip(null));

  useLayoutEffect(() => {
    if (!tooltip) {
      return;
    }

    const hideTooltip = (): void => {
      setTooltip(null);
    };

    window.addEventListener("resize", hideTooltip);
    window.addEventListener("scroll", hideTooltip, true);
    return () => {
      window.removeEventListener("resize", hideTooltip);
      window.removeEventListener("scroll", hideTooltip, true);
    };
  }, [tooltip]);

  const show = (target: EventTarget): void => {
    const nextTooltip = readComposerChipTooltipState(target);
    if (!nextTooltip) {
      return;
    }

    setTooltip((current) => {
      if (
        current?.text === nextTooltip.text &&
        current.left === nextTooltip.left &&
        current.top === nextTooltip.top &&
        current.side === nextTooltip.side
      ) {
        return current;
      }

      return nextTooltip;
    });
  };

  const onMouseOut = (event: MouseEvent<HTMLDivElement>): void => {
    const currentChip = readComposerTooltipChipElement(event.target);
    if (!currentChip) {
      return;
    }

    const nextChip = readComposerTooltipChipElement(event.relatedTarget);
    if (currentChip === nextChip) {
      return;
    }

    setTooltip(null);
  };

  return { tooltip, show, onMouseOut, hide: () => setTooltip(null) };
};
