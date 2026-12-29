import { KANBAN_CARD_CONTENT_WIDTH_PX, KANBAN_LABEL_ROW_GAP_PX } from "./kanban-layout";

const LABEL_CHIP_ICON_AND_GAP_PX = 18;
const LABEL_CHIP_HORIZONTAL_PADDING_PX = 20;
const LABEL_CHIP_BORDER_PX = 2;
const LABEL_CHIP_BASE_WIDTH_PX =
  LABEL_CHIP_ICON_AND_GAP_PX + LABEL_CHIP_HORIZONTAL_PADDING_PX + LABEL_CHIP_BORDER_PX;
const OVERFLOW_CHIP_HORIZONTAL_PADDING_PX = 20;
const OVERFLOW_CHIP_BORDER_PX = 2;
const OVERFLOW_CHIP_BASE_WIDTH_PX = OVERFLOW_CHIP_HORIZONTAL_PADDING_PX + OVERFLOW_CHIP_BORDER_PX;
const MEASURE_ROOT_STYLE =
  "position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none;white-space:nowrap;";

// Keep these utility classes aligned with TaskLabelChip's text styles.
const LABEL_TEXT_CLASS = "text-[11px] font-medium whitespace-nowrap";
const OVERFLOW_TEXT_CLASS = "text-[11px] font-semibold whitespace-nowrap";

type ResolveTaskLabelOverflowOptions = {
  availableWidthPx?: number;
  gapPx?: number;
  measureLabelWidth?: (label: string) => number;
  measureOverflowWidth?: (hiddenCount: number) => number;
};

type TaskLabelOverflowResult = {
  visibleLabels: string[];
  hiddenLabels: string[];
};

type TextMeasureElements = {
  label: HTMLSpanElement;
  overflow: HTMLSpanElement;
};

let textMeasureElements: TextMeasureElements | undefined;
const measuredTextWidthCache = new Map<string, number>();

const getTextMeasureElements = (): TextMeasureElements => {
  if (textMeasureElements !== undefined) {
    return textMeasureElements;
  }

  const root = document.createElement("div");
  root.setAttribute("style", MEASURE_ROOT_STYLE);

  const label = document.createElement("span");
  label.className = LABEL_TEXT_CLASS;
  root.appendChild(label);

  const overflow = document.createElement("span");
  overflow.className = OVERFLOW_TEXT_CLASS;
  root.appendChild(overflow);

  (document.body ?? document.documentElement).appendChild(root);
  textMeasureElements = { label, overflow };
  return textMeasureElements;
};

const measureTextWidth = ({ text, kind }: { text: string; kind: "label" | "overflow" }): number => {
  const cacheKey = `${kind}:${text}`;
  const cachedWidth = measuredTextWidthCache.get(cacheKey);
  if (cachedWidth !== undefined) {
    return cachedWidth;
  }

  const target = getTextMeasureElements()[kind];
  target.textContent = text;
  const width = Math.ceil(target.getBoundingClientRect().width);
  measuredTextWidthCache.set(cacheKey, width);
  return width;
};

const defaultMeasureLabelWidth = (label: string): number =>
  LABEL_CHIP_BASE_WIDTH_PX + measureTextWidth({ text: label, kind: "label" });

const defaultMeasureOverflowWidth = (hiddenCount: number): number =>
  OVERFLOW_CHIP_BASE_WIDTH_PX + measureTextWidth({ text: `+${hiddenCount}`, kind: "overflow" });

export const resolveTaskLabelOverflow = (
  labels: string[],
  options: ResolveTaskLabelOverflowOptions = {},
): TaskLabelOverflowResult => {
  const {
    availableWidthPx = KANBAN_CARD_CONTENT_WIDTH_PX,
    gapPx = KANBAN_LABEL_ROW_GAP_PX,
    measureLabelWidth = defaultMeasureLabelWidth,
    measureOverflowWidth = defaultMeasureOverflowWidth,
  } = options;
  let visibleCount = labels.length;
  let usedWidth = 0;

  for (let index = 0; index < labels.length; index += 1) {
    const label = labels[index] ?? "";
    const labelWidth = measureLabelWidth(label);

    const nextWidth = usedWidth + (index > 0 ? gapPx : 0) + labelWidth;
    const hiddenCount = labels.length - (index + 1);
    const reservedOverflowWidth = hiddenCount > 0 ? gapPx + measureOverflowWidth(hiddenCount) : 0;

    if (nextWidth + reservedOverflowWidth <= availableWidthPx) {
      usedWidth = nextWidth;
      continue;
    }

    visibleCount = index;
    break;
  }

  return {
    visibleLabels: labels.slice(0, visibleCount),
    hiddenLabels: labels.slice(visibleCount),
  };
};
