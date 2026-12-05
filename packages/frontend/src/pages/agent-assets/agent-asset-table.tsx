import type { RuntimeKind } from "@openducktor/contracts";
import {
  type AgentAssetCopy,
  type AgentAssetRow,
  copyRuntimes,
} from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { Bot, ChevronRight, Pencil, Trash2, UserRound } from "lucide-react";
import {
  type CSSProperties,
  memo,
  type ReactElement,
  type ReactNode,
  useMemo,
  useState,
} from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { ActionMenu, type MenuCommand } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { CssPresenceReveal } from "@/components/ui/css-presence-reveal";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  displayPath,
  LEVEL_LABELS,
  placeLabel,
  runtimeLabel,
  runtimeList,
  SOURCE_LABELS,
} from "./agent-asset-labels";
import { type AgentAssetAddAction, AgentAssetRuntimeCell } from "./agent-asset-runtime-cell";
import { TableFrame, TableHeader } from "./agent-asset-table-frame";
import { GRID, gridColumns } from "./agent-asset-table-grid";
import { useAgentAssetScope } from "./agent-asset-scope";

export type AgentAssetTableActions = {
  add: (row: AgentAssetRow, runtimeKind: RuntimeKind) => AgentAssetAddAction;
  onEdit: (copy: AgentAssetCopy, row: AgentAssetRow) => void;
  onDelete: (copy: AgentAssetCopy, row: AgentAssetRow) => void;
};

const LOADING_CELL = { state: "loading" } as const;

const NO_ADD: AgentAssetAddAction = { reason: "This runtime has no column." };

function Chip({ children, icon }: { children: string; icon?: ReactNode }): ReactElement {
  return (
    <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md border border-border bg-muted/40 px-1.5 text-[11px] font-medium leading-none text-muted-foreground">
      {icon}
      {children}
    </span>
  );
}

const INVOCATION_CHIPS = {
  user_only: { label: "Only you", icon: <UserRound className="size-3" aria-hidden /> },
  agent_only: { label: "Only the agent", icon: <Bot className="size-3" aria-hidden /> },
} as const;
const invocationChip = (row: AgentAssetRow) => {
  const { content } = row.primaryCopy.definition;
  return content?.kind === "skill" && content.invocation !== "agent_and_user"
    ? INVOCATION_CHIPS[content.invocation]
    : null;
};

function PathText({ path }: { path: string }): ReactElement {
  const { repoPath } = useAgentAssetScope();
  const shown = displayPath(path, repoPath);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="-mx-1 min-w-0 truncate rounded-sm px-1 font-mono text-xs text-muted-foreground outline-none [direction:rtl] [text-align:left] focus-visible:ring-2 focus-visible:ring-ring"
          tabIndex={0}
        >
          <bdi>{shown}</bdi>
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-md break-all font-mono text-xs">
        {path}
      </TooltipContent>
    </Tooltip>
  );
}

function CopyRuntimes({ copy }: { copy: AgentAssetCopy }): ReactElement {
  const activeIn = new Set(copy.activeIn);
  return (
    <span className="flex shrink-0 items-center -space-x-1">
      {copyRuntimes(copy).map((runtimeKind) => (
        <Tooltip key={runtimeKind}>
          <TooltipTrigger asChild>
            <span
              className={cn(
                "flex size-6 items-center justify-center rounded-full border border-border bg-background ring-2 ring-card",
                !activeIn.has(runtimeKind) && "opacity-50",
              )}
            >
              <AgentRuntimeIcon runtimeKind={runtimeKind} className="size-3.5" />
              <span className="sr-only">{runtimeLabel(runtimeKind)}</span>
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {activeIn.has(runtimeKind)
              ? `${runtimeLabel(runtimeKind)} uses this copy`
              : `${runtimeLabel(runtimeKind)} reads this copy but uses another one`}
          </TooltipContent>
        </Tooltip>
      ))}
    </span>
  );
}

function CopyDetails({
  copy,
  row,
  actions,
}: {
  copy: AgentAssetCopy;
  row: AgentAssetRow;
  actions: AgentAssetTableActions;
}): ReactElement {
  const { repoPath } = useAgentAssetScope();
  const { definition } = copy;
  const runtimes = copyRuntimes(copy);
  const canEdit = definition.actions.edit && definition.content !== null;
  const commands: MenuCommand[] = [];
  if (definition.actions.delete) {
    commands.push({
      label: "Delete",
      Icon: Trash2,
      run: () => actions.onDelete(copy, row),
      destructive: true,
    });
  }
  return (
    <li className="flex flex-col gap-1 py-2 pr-1.5 pl-3">
      <div className="flex min-h-8 min-w-0 items-center gap-3">
        <CopyRuntimes copy={copy} />
        <span className="flex shrink-0 items-center gap-1">
          <Chip>{placeLabel(definition)}</Chip>
          {definition.enabled ? null : <Chip>Off</Chip>}
        </span>
        {definition.path ? (
          <PathText path={definition.path} />
        ) : (
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            {definition.sourceLabel ?? `Defined by ${runtimeList(runtimes)}`}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {canEdit ? (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 text-muted-foreground hover:text-foreground"
              onClick={() => actions.onEdit(copy, row)}
              aria-label={`Edit ${definition.name} in ${runtimeList(runtimes)}`}
              title="Edit"
            >
              <Pencil className="size-3.5" aria-hidden />
            </Button>
          ) : null}
          <ActionMenu
            label={`More actions for ${definition.name} in ${runtimeList(runtimes)}`}
            commands={commands}
          />
        </span>
      </div>
      {definition.stateReason ? (
        <p className="pl-px text-xs text-muted-foreground">
          {displayPath(definition.stateReason, repoPath)}
        </p>
      ) : null}
    </li>
  );
}

const CELL_CLASS =
  "@container pointer-events-none flex min-h-8 min-w-0 items-center [&_[title]]:pointer-events-auto [&_button]:pointer-events-auto [&_button]:relative";

const AgentAssetTableRow = memo(function AgentAssetTableRow({
  row,
  runtimes,
  columns,
  actions,
}: {
  row: AgentAssetRow;
  runtimes: readonly RuntimeKind[];
  columns: CSSProperties;
  actions: AgentAssetTableActions;
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const detailsId = `agent-asset-${row.key}`;
  const adds = useMemo(
    () => runtimes.map((runtimeKind) => actions.add(row, runtimeKind)),
    [actions, row, runtimes],
  );
  const places = [...new Set(row.copies.map((copy) => placeLabel(copy.definition)))].filter(
    (place) => place !== SOURCE_LABELS.other,
  );
  const chips = places.length === 1 && places[0] === LEVEL_LABELS.user ? [] : places;
  const invocation = invocationChip(row);
  return (
    <li
      className={cn(
        // The browser skips the layout and paint of a row out of view, so a long list stays fast.
        "group/row border-b border-border transition-colors [contain-intrinsic-size:auto_3.25rem] [content-visibility:auto] last:border-b-0",
        expanded ? "bg-muted/40" : "hover:bg-muted/30",
      )}
    >
      <div style={columns} className={cn(GRID, "relative items-center px-3 py-2")}>
        <button
          type="button"
          className="@container flex min-h-8 min-w-0 items-center gap-2 text-left outline-none after:absolute after:inset-0 after:cursor-pointer focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
          aria-expanded={expanded}
          aria-controls={detailsId}
          aria-label={`${expanded ? "Hide" : "Show"} definitions of ${row.name}`}
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronRight
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-200",
              expanded && "rotate-90",
            )}
            aria-hidden
          />
          <span className="truncate text-sm font-medium text-foreground">{row.name}</span>
          {chips.length > 0 || invocation ? (
            <span className="hidden shrink-0 gap-1 @[12rem]:flex">
              {chips.map((place) => (
                <Chip key={place}>{place}</Chip>
              ))}
              {invocation ? <Chip icon={invocation.icon}>{invocation.label}</Chip> : null}
            </span>
          ) : null}
        </button>
        {runtimes.map((runtimeKind, index) => (
          <div key={runtimeKind} className={CELL_CLASS}>
            <AgentAssetRuntimeCell
              runtimeKind={runtimeKind}
              name={row.name}
              cell={row.cells[runtimeKind] ?? LOADING_CELL}
              add={adds[index] ?? NO_ADD}
            />
          </div>
        ))}
        {row.description ? (
          <p
            className={cn(
              "col-[1/-2] -mt-1 max-w-[90ch] pl-6 text-xs leading-5 text-muted-foreground",
              expanded ? "relative cursor-text text-pretty whitespace-pre-line" : "truncate",
            )}
          >
            {row.description}
          </p>
        ) : null}
      </div>
      <CssPresenceReveal
        open={expanded}
        className="pr-3 pb-3 pl-9"
        motionClassName="css-presence-reveal-padded"
      >
        <ul
          id={detailsId}
          aria-label={`Definitions of ${row.name}`}
          className="divide-y divide-border rounded-lg border border-border bg-card"
        >
          {row.copies.map((copy) => (
            <CopyDetails key={copy.id} copy={copy} row={row} actions={actions} />
          ))}
        </ul>
      </CssPresenceReveal>
    </li>
  );
});

export const AgentAssetTable = memo(function AgentAssetTable({
  rows,
  runtimes,
  loadingRuntimes,
  empty,
  actions,
}: {
  rows: readonly AgentAssetRow[];
  runtimes: readonly RuntimeKind[];
  /** The runtimes whose list is not read yet. Their cells and headers show that they load. */
  loadingRuntimes: readonly RuntimeKind[];
  empty: ReactElement;
  actions: AgentAssetTableActions;
}): ReactElement {
  const columns = useMemo(() => gridColumns(runtimes), [runtimes]);
  if (rows.length === 0) {
    return <div className="rounded-lg border border-border bg-card">{empty}</div>;
  }
  return (
    <TableFrame>
      <TableHeader runtimes={runtimes} loadingRuntimes={loadingRuntimes} />
      <ul aria-label="Agent assets">
        {rows.map((row) => (
          <AgentAssetTableRow
            key={row.key}
            row={row}
            runtimes={runtimes}
            columns={columns}
            actions={actions}
          />
        ))}
      </ul>
    </TableFrame>
  );
});
