import {
  ChevronDown,
  FolderGit2,
  LaptopMinimal,
  type LucideIcon,
  ShieldAlert,
  ShieldQuestionMark,
} from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * Where an element takes its value from: only this host (`local`), the repository, a local value
 * in place of the repository value (`override`), a repository that the user does not trust, or a
 * repository file with a problem.
 */
export type RepositoryControlStatus = "local" | "shared" | "override" | "untrusted" | "blocked";

/** The look of each status. Every status has the same quiet button: only the color and icons change. */
const STATUS_LOOK = {
  local: {
    label: "Save in repository",
    icon: FolderGit2,
    className: "text-muted-foreground hover:text-foreground",
  },
  shared: { label: "In repository", icon: FolderGit2, className: "text-info-muted" },
  override: {
    label: "Server value",
    icon: LaptopMinimal,
    className: "text-muted-foreground hover:text-foreground",
  },
  untrusted: {
    label: "In repository",
    icon: FolderGit2,
    className: "text-muted-foreground hover:text-foreground",
  },
  blocked: { label: "Blocked", icon: ShieldAlert, className: "text-destructive-muted" },
} satisfies Record<RepositoryControlStatus, { label: string; icon: LucideIcon; className: string }>;

export type RepositoryControlItem = { readonly label: string; readonly run: () => void };

const CONTROL_CLASS =
  "h-6 shrink-0 gap-1 px-1.5 font-medium [&_svg:not([class*='size-'])]:size-3.5";

/** The icon button of a list row, the size of the other row buttons. */
const ICON_CONTROL_CLASS = "size-8 shrink-0";

/** The icon of an icon-only control, with its label in a tooltip. */
function IconTooltip({ label, children }: { label: string; children: ReactElement }): ReactElement {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side="top">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * The repository status of a setting, an action, or a workflow: a button that saves a local
 * element in the repository, or a menu for an element of the repository. The menu is off without
 * items.
 */
export function RepositoryControl({
  status,
  subject,
  items,
  onSave,
  disabled = false,
  iconOnly = false,
}: {
  readonly status: RepositoryControlStatus;
  /** The name of the element, for screen readers. */
  readonly subject: string;
  /** The menu of every status except `local`. */
  readonly items: readonly RepositoryControlItem[];
  /** The command of the `local` status. Null turns the button off. */
  readonly onSave: (() => void) | null;
  readonly disabled?: boolean;
  /** Only the icon, with the label in a tooltip, for a list row. */
  readonly iconOnly?: boolean;
}): ReactElement {
  const look = STATUS_LOOK[status];
  const Icon = look.icon;
  const size = iconOnly ? "icon" : "xs";
  const className = cn(iconOnly ? ICON_CONTROL_CLASS : CONTROL_CLASS, look.className);
  if (status === "local") {
    const button = (
      <Button
        type="button"
        variant="ghost"
        size={size}
        aria-label={`Save ${subject} in repository`}
        disabled={disabled || onSave === null}
        className={className}
        onClick={() => onSave?.()}
      >
        <Icon aria-hidden="true" />
        {iconOnly ? null : look.label}
      </Button>
    );
    return iconOnly ? <IconTooltip label={look.label}>{button}</IconTooltip> : button;
  }
  const untrusted = status === "untrusted";
  const stateLabel = `${look.label}${untrusted ? ", not trusted" : ""}`;
  const TrailingIcon = untrusted ? ShieldQuestionMark : ChevronDown;
  const trigger = (
    <DropdownMenuTrigger asChild>
      <Button
        type="button"
        variant="ghost"
        size={size}
        aria-label={`${subject}: ${stateLabel}`}
        disabled={disabled || items.length === 0}
        className={className}
      >
        <Icon aria-hidden="true" />
        {iconOnly ? null : look.label}
        {iconOnly ? null : <TrailingIcon aria-hidden="true" className="size-3 opacity-70" />}
      </Button>
    </DropdownMenuTrigger>
  );
  return (
    <DropdownMenu modal={false}>
      {iconOnly ? <IconTooltip label={stateLabel}>{trigger}</IconTooltip> : trigger}
      <DropdownMenuContent align="end">
        {items.map((item) => (
          <DropdownMenuItem key={item.label} onSelect={item.run}>
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
