import type { WorkflowLibraryState } from "@openducktor/contracts";
import { ChevronRight } from "lucide-react";
import {
  Fragment,
  type ReactElement,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import { toneAccentClass } from "../state-tone";

/** The most columns that a strip names. A longer board names its first ones and its last one. */
const SHOWN = 5;

/** How many middle columns a strip names when it has the room. */
const mostMiddle = (count: number): number => (count <= SHOWN ? Math.max(0, count - 2) : SHOWN - 3);

/**
 * How many middle columns fit on one line. Each new width or new columns of the strip start from
 * the most, and before each paint a strip that overflows names one middle column less, down to its
 * first and last columns.
 */
const useFittedMiddle = (
  strip: RefObject<HTMLOListElement | null>,
  states: readonly WorkflowLibraryState[],
): number => {
  const most = mostMiddle(states.length);
  const [fit, setFit] = useState({ width: -1, states, shown: most });
  useLayoutEffect(() => {
    const element = strip.current;
    if (element && fit.shown > 0 && element.scrollWidth > element.clientWidth)
      setFit((last) => ({ ...last, shown: last.shown - 1 }));
  }, [strip, fit]);
  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    const measure = (): void => {
      const width = element.clientWidth;
      setFit((last) =>
        last.width === width && last.states === states ? last : { width, states, shown: most },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [strip, states, most]);
  return Math.min(fit.shown, most);
};

/**
 * The board columns of a workflow in order, each with its colour, such as Backlog › In progress ›
 * Done, on one line. A long board, or a narrow strip, names its first columns, a count of the
 * others, and its last column, so the end of the flow always shows. The tooltip names every column.
 */
export function StatePipeline({
  states,
  className,
}: {
  states: readonly WorkflowLibraryState[];
  className?: string;
}): ReactElement {
  const strip = useRef<HTMLOListElement>(null);
  const middle = states.slice(1, -1);
  const shown = useFittedMiddle(strip, states);
  const hidden = middle.length - shown;
  // With no middle column left, the first and last labels shorten, so the last column still shows.
  const endsShorten = shown === 0;
  const items: (WorkflowLibraryState | { id: string; hidden: number })[] = [
    ...states.slice(0, 1 + shown),
    ...(hidden > 0 ? [{ id: "\u0000more", hidden }] : []),
    ...(states.length > 1 ? [states.at(-1)!] : []),
  ];
  return (
    <ol
      ref={strip}
      aria-label="Board columns"
      title={states.map(({ label }) => label).join(" › ")}
      className={cn(
        "flex min-w-0 items-center gap-x-1 overflow-hidden text-xs text-muted-foreground",
        className,
      )}
    >
      {items.map((item, index) => (
        <Fragment key={item.id}>
          {index > 0 ? (
            <li aria-hidden="true" className="shrink-0 text-muted-foreground">
              <ChevronRight className="size-3" />
            </li>
          ) : null}
          {"hidden" in item ? (
            <li className="shrink-0 rounded-full bg-muted px-1.5 tabular-nums">+{item.hidden}</li>
          ) : (
            <li
              className={cn(
                "flex items-center gap-1.5 whitespace-nowrap",
                endsShorten ? "min-w-0" : "shrink-0",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  toneAccentClass(item.tone ?? "neutral"),
                )}
              />
              <span className="truncate">{item.label}</span>
            </li>
          )}
        </Fragment>
      ))}
    </ol>
  );
}
