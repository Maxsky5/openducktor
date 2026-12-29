import {
  runnerReconnectGuide,
  runnerStartCommand,
} from "@openducktor/frontend-core/queries/runner-management";
import { ChevronDown, Terminal } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { focusDialogContent } from "@/lib/focus-dialog-content";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";

export function CopyButton({ item, value }: { item: string; value: string }): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard({ successMessage: "Copied to clipboard" });
  const label = `Copy ${item}`;
  return (
    <CopyIconButton
      copied={copied}
      ariaLabel={label}
      tooltipLabel={label}
      tooltipSide="top"
      className="shrink-0 border-0 bg-transparent shadow-none hover:bg-transparent"
      onClick={() => void copyToClipboard(value)}
    />
  );
}

export function RunnerCommand({ command }: { command: string }): ReactElement {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/50 py-2 pl-3 pr-2">
      <code className="min-w-0 flex-1 select-text wrap-anywhere hyphens-none text-balance text-xs leading-5">
        {command}
      </code>
      <CopyButton item="command" value={command} />
    </div>
  );
}

/** Shows how to bring an offline runner back. */
export function ReconnectRunner({
  align = "end",
  className,
}: {
  align?: "center" | "end";
  className?: string;
}): ReactElement {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="outline" className={className}>
          <Terminal /> Reconnect <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        aria-label="Reconnect runner"
        onOpenAutoFocus={focusDialogContent}
        className="grid w-[22rem] max-w-[var(--radix-popover-content-available-width)] gap-3 p-4"
      >
        <p className="text-sm text-muted-foreground">{runnerReconnectGuide.running}</p>
        <p className="text-sm text-muted-foreground">{runnerReconnectGuide.stopped}</p>
        <RunnerCommand command={runnerStartCommand("npx")} />
      </PopoverContent>
    </Popover>
  );
}
