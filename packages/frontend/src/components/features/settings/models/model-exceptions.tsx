import type { RunnerId } from "@openducktor/contracts";
import { plural } from "@openducktor/frontend-core/lib/plural";
import type { ModelsPage } from "@openducktor/frontend-core/models/use-models-page";
import { ChevronRight } from "lucide-react";
import type { ReactElement } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** Marks a value that the runner of the page sets itself. */
export function ExceptionBadge(): ReactElement {
  return (
    <Badge variant="secondary" className="h-5 shrink-0 px-2 py-0 text-[11px]">
      Exception
    </Badge>
  );
}

/** The runners that do not follow the value for all runners. A selected one opens its view. */
export function ModelExceptions({
  exceptions,
  subject,
  runnerName,
  selectLevel,
}: Pick<ModelsPage, "runnerName" | "selectLevel"> & {
  exceptions: readonly { runnerId: RunnerId; text: string }[];
  /** The model or the default that has the exceptions, for screen readers. */
  subject: string;
}): ReactElement {
  const label = plural(exceptions.length, "exception");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="relative z-[1] h-5 rounded-full px-2 text-[11px] font-medium"
          aria-label={`${label} for ${subject}`}
        >
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={`Exceptions for ${subject}`}
        className="w-64 max-w-[calc(100vw-2rem)] p-1"
      >
        <ul>
          {exceptions.map(({ runnerId, text }) => (
            <li key={runnerId}>
              <Button
                type="button"
                variant="ghost"
                className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left"
                onClick={() => selectLevel(runnerId)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{runnerName(runnerId)}</span>
                  <span className="block text-xs font-normal text-muted-foreground">{text}</span>
                </span>
                <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
