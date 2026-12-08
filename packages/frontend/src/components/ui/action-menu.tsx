import { Ellipsis, Loader2, type LucideIcon } from "lucide-react";
import { type ReactElement, type RefObject, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type MenuCommand = {
  readonly label: string;
  readonly Icon: LucideIcon;
  /** Gets the menu button, which a dialog of the command can give the focus back to. */
  readonly run: (menuButton: HTMLButtonElement | null) => void;
  readonly disabled?: boolean;
  readonly reason?: string;
  readonly destructive?: boolean;
  readonly busy?: boolean;
};

const ITEM_CLASS =
  "h-8 gap-2 rounded-md border border-transparent px-3 text-xs font-medium [&_svg]:size-3.5";
const REGULAR_CLASS = "text-foreground focus:bg-accent/60";
const DESTRUCTIVE_CLASS =
  "text-destructive-muted focus:border-destructive-border/60 focus:bg-destructive-surface/70 focus:text-destructive-surface-foreground dark:focus:bg-destructive-surface/55";

function CommandItem({
  command,
  menuButton,
}: {
  command: MenuCommand;
  menuButton: RefObject<HTMLButtonElement | null>;
}): ReactElement {
  const { label, Icon, run, disabled, reason, destructive, busy } = command;
  return (
    <DropdownMenuItem
      disabled={disabled}
      onSelect={() => run(menuButton.current)}
      className={cn(
        ITEM_CLASS,
        destructive ? DESTRUCTIVE_CLASS : REGULAR_CLASS,
        // A disabled command dims its icon and mutes its label. Its reason stays readable below.
        reason && "h-auto items-start py-1.5 data-[disabled]:opacity-100",
      )}
    >
      {busy ? (
        <Loader2 className="animate-spin text-current" />
      ) : (
        <Icon
          className={cn("text-current", reason && "mt-0.5", reason && disabled && "opacity-50")}
        />
      )}
      {reason ? (
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className={cn(disabled && "text-muted-foreground")}>{label}</span>
          <span className="font-normal text-muted-foreground">{reason}</span>
        </span>
      ) : (
        label
      )}
    </DropdownMenuItem>
  );
}

export function ActionMenu({
  label,
  commands,
  align = "end",
}: {
  label: string;
  commands: readonly MenuCommand[];
  align?: "start" | "end";
}): ReactElement | null {
  const trigger = useRef<HTMLButtonElement>(null);
  if (commands.length === 0) return null;
  const regular = commands.filter(({ destructive }) => !destructive);
  const destructive = commands.filter(({ destructive: isDestructive }) => isDestructive);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
          aria-label={label}
          title={label}
          ref={trigger}
        >
          <Ellipsis className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-56 p-1.5">
        {regular.map((command) => (
          <CommandItem key={command.label} command={command} menuButton={trigger} />
        ))}
        {regular.length > 0 && destructive.length > 0 ? <DropdownMenuSeparator /> : null}
        {destructive.map((command) => (
          <CommandItem key={command.label} command={command} menuButton={trigger} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
