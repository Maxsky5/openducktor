import { plural } from "@openducktor/frontend-core/lib/plural";
import { modelUsesOfRow } from "@openducktor/frontend-core/models/model-defaults";
import {
  DEFAULT_MODEL_LIST_FILTERS,
  type ModelListFilters,
  type ModelListGroup,
  type ModelListRow,
  modelGroupState,
  repeatedModelNames,
} from "@openducktor/frontend-core/models/model-list";
import {
  modelExceptionText,
  modelGroupCount,
  modelGroupLabel,
  modelListEmptyText,
  modelRowDetails,
  onlyOnText,
} from "@openducktor/frontend-core/models/model-page-text";
import { useModelListFilters } from "@openducktor/frontend-core/models/use-model-list-filters";
import type { ModelsPage } from "@openducktor/frontend-core/models/use-models-page";
import {
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleMinus,
} from "lucide-react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { memo, useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { ModelFavoriteStar } from "@/components/features/agents/model-picker/model-picker-list";
import { Button } from "@/components/ui/button";
import { CssPresenceReveal } from "@/components/ui/css-presence-reveal";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ToolbarSearchField } from "@/components/ui/search-field";
import { SwitchIndicator } from "@/components/ui/switch";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { cn } from "@/lib/utils";
import { ExceptionBadge, ModelExceptions } from "./model-exceptions";
import { ModelGroupSkeleton } from "./model-group-skeleton";

const STATUSES: readonly { value: ModelListFilters["status"]; label: string }[] = [
  { value: "all", label: "All" },
  { value: "enabled", label: "On" },
  { value: "disabled", label: "Off" },
  { value: "favorites", label: "Favorites" },
  { value: "exceptions", label: "Exceptions" },
];

type RowActions = Pick<ModelsPage, "runnerName" | "selectLevel" | "setEnabled" | "setFavorite">;

const ModelRow = memo(function ModelRow({
  row,
  provider,
  showId,
  uses,
  runnerName,
  selectLevel,
  setEnabled,
  setFavorite,
}: RowActions & {
  row: ModelListRow;
  provider: string;
  showId: boolean;
  /** The labels of the defaults that use the model. */
  uses: string;
}) {
  const { name, model, enabled, favorite } = row;
  const details = [
    ...(showId ? [model.modelId] : []),
    ...modelRowDetails(row, runnerName),
    ...(uses ? [uses] : []),
  ].join(" · ");
  return (
    <li className="group/model relative flex min-h-11 min-w-0 items-center gap-2 border-border py-1 pr-4 pl-8 not-last:border-b transition-colors hover:bg-accent/50 [content-visibility:auto] [contain-intrinsic-block-size:auto_2.75rem]">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(
          "relative z-[1] size-8 shrink-0 scroll-mt-[calc(var(--model-toolbar)+3rem)] transition-opacity",
          // The stars stay quiet until the user points at a row, so the favorites stand out.
          !favorite &&
            "opacity-faint-40 group-focus-within/model:opacity-100 group-hover/model:opacity-100",
        )}
        aria-label={`${favorite ? "Remove" : "Add"} ${name} ${favorite ? "from" : "to"} favorites`}
        aria-pressed={favorite}
        onClick={() => setFavorite(model, !favorite)}
      >
        <ModelFavoriteStar active={favorite} />
      </Button>
      {/* The name starts under the name of the provider. */}
      <div className="-ml-2 flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5">
        <p
          data-off={!enabled}
          className="text-sm font-medium wrap-anywhere transition-colors data-[off=true]:text-muted-foreground"
        >
          {name}
        </p>
        {details ? <p className="text-xs wrap-anywhere text-muted-foreground">{details}</p> : null}
      </div>
      {row.isException ? <ExceptionBadge /> : null}
      {row.exceptions.length ? (
        <ModelExceptions
          subject={name}
          runnerName={runnerName}
          selectLevel={selectLevel}
          exceptions={row.exceptions.map((exception) => ({
            runnerId: exception.runnerId,
            text: modelExceptionText(exception),
          }))}
        />
      ) : null}
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={`${name} from ${provider}`}
        title={model.modelId}
        // The whole row turns the model on or off.
        className="flex scroll-mt-[calc(var(--model-toolbar)+3rem)] rounded-full outline-none after:absolute after:inset-0 focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setEnabled([row], !enabled)}
      >
        <SwitchIndicator checked={enabled} />
      </button>
    </li>
  );
});

const ModelRows = memo(function ModelRows({
  rows,
  provider,
  defaultUses,
  ...actions
}: RowActions & {
  rows: readonly ModelListRow[];
  provider: string;
  defaultUses: ModelsPage["uses"];
}) {
  const repeatedNames = repeatedModelNames(rows);
  return (
    <ul className="border-t border-border">
      {rows.map((row) => (
        <ModelRow
          key={row.key}
          row={row}
          provider={provider}
          showId={repeatedNames.has(row.name)}
          uses={modelUsesOfRow(row, defaultUses)
            .map((use) => use.label)
            .join(" · ")}
          {...actions}
        />
      ))}
    </ul>
  );
});

/** One provider: a row that opens its models, with a switch for all of them. */
const ModelGroup = memo(function ModelGroup({
  group,
  label,
  isOpen,
  onToggle,
  defaultUses,
  ...actions
}: RowActions & {
  group: ModelListGroup;
  label: string;
  isOpen: boolean;
  /** `isStuck` tells that the user scrolled into the models of the provider. */
  onToggle: (key: string, isStuck: boolean) => void;
  defaultUses: ModelsPage["uses"];
}) {
  const { key, rows, runtimeKind, onlyOn } = group;
  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLDivElement>(null);
  const state = modelGroupState(rows);
  const toggle = () => {
    const section = sectionRef.current!;
    // The heading of a long list sticks. It keeps its place when the models under it leave.
    const isStuck =
      section.getBoundingClientRect().top < headingRef.current!.getBoundingClientRect().top - 1;
    if (isStuck) section.scrollIntoView({ block: "start" });
    onToggle(key, isStuck);
  };
  return (
    <section
      ref={sectionRef}
      aria-label={label}
      className="scroll-mt-(--model-toolbar) not-first:pt-px"
    >
      {/* The shadow divides the providers, and it is the top edge of a heading that sticks. */}
      <div
        ref={headingRef}
        className="sticky top-[calc(var(--model-toolbar)+1px)] z-10 bg-card shadow-[0_-1px_var(--border)]"
      >
        <div
          data-open={isOpen}
          className="relative flex h-11 items-center gap-2 pr-4 pl-4 transition-colors hover:bg-accent/50 data-[open=true]:bg-well-30"
        >
          <ChevronRight
            aria-hidden
            data-open={isOpen}
            className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-(--motion-ease-out) data-[open=true]:rotate-90 motion-reduce:transition-none"
          />
          <AgentRuntimeIcon runtimeKind={runtimeKind} />
          <h4 className="min-w-0 text-sm font-semibold">
            <button
              type="button"
              aria-expanded={isOpen}
              // The whole row opens the provider.
              className="block max-w-full truncate outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
              onClick={toggle}
            >
              {label}
            </button>
          </h4>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {onlyOn ? onlyOnText(onlyOn, actions.runnerName) : null}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {modelGroupCount(rows)}
          </span>
          <button
            type="button"
            role="checkbox"
            aria-checked={state}
            aria-label={`All models from ${label}`}
            title={state === true ? "Turn all off" : "Turn all on"}
            className="relative z-[1] ml-1 flex rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => actions.setEnabled(rows, state !== true)}
          >
            <SwitchIndicator checked={state} />
          </button>
        </div>
      </div>
      <CssPresenceReveal open={isOpen} motionClassName="css-presence-reveal-padded">
        <ModelRows rows={rows} provider={label} defaultUses={defaultUses} {...actions} />
      </CssPresenceReveal>
    </section>
  );
});

const StatusFilter = memo(function StatusFilter({
  value,
  setFilters,
}: {
  value: ModelListFilters["status"];
  setFilters: (next: Partial<ModelListFilters>) => void;
}) {
  return (
    <ToggleTabs
      aria-label="Model status"
      className="order-last max-w-full overflow-x-auto @max-[30rem]:w-full @[40rem]:order-none"
      value={value}
      onValueChange={(status) => setFilters({ status })}
    >
      {STATUSES.map((status) => (
        <ToggleTabsItem
          key={status.value}
          value={status.value}
          className="@max-[30rem]:grow @max-[30rem]:px-2"
        >
          {status.label}
        </ToggleTabsItem>
      ))}
    </ToggleTabs>
  );
});

export const ModelList = memo(function ModelList({
  groups,
  uses,
  isLoading,
  runnerId,
  ...actions
}: RowActions & Pick<ModelsPage, "groups" | "uses" | "runnerId"> & { isLoading: boolean }) {
  const {
    filters,
    shownFilters,
    isFiltered,
    setFilters: changeFilters,
    visibleGroups,
    openGroups,
    toggleGroup,
    setAllOpen,
  } = useModelListFilters(groups);
  const headingId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const isToolbarStuck = useRef(false);
  // The list keeps the height of the pane when it gets short under a user who scrolled into it.
  const [holdsPlace, setHoldsPlace] = useState(false);
  const toggle = useCallback(
    (key: string, isStuck: boolean) => {
      setHoldsPlace(isStuck);
      toggleGroup(key);
    },
    [toggleGroup],
  );
  const setFilters = useCallback(
    (next: Partial<ModelListFilters>) => {
      isToolbarStuck.current =
        listRef.current!.getBoundingClientRect().top <
        toolbarRef.current!.getBoundingClientRect().top;
      setHoldsPlace(isToolbarStuck.current);
      changeFilters(next);
    },
    [changeFilters],
  );
  // The first results are under a toolbar that sticks over the list, so they scroll into view.
  useLayoutEffect(() => {
    if (!isToolbarStuck.current) return;
    isToolbarStuck.current = false;
    listRef.current?.scrollIntoView({ block: "start" });
  }, [shownFilters]);
  // The group headings stick under the toolbar, whose height changes with the width.
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current!;
    const observer = new ResizeObserver(() => {
      listRef.current?.style.setProperty("--model-toolbar", `${toolbar.offsetHeight}px`);
    });
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);
  const searchId = useId();
  const { setEnabled } = actions;
  const rows = visibleGroups.flatMap((group) => group.rows);
  const labelOf = (group: ModelListGroup) => modelGroupLabel(group, groups);
  const shown = plural(rows.length, "model");
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <h3 id={headingId} className="text-sm font-semibold text-foreground">
        Available models
      </h3>
      <div
        ref={listRef}
        className={cn(
          "@container min-w-0",
          (isFiltered || holdsPlace) && "min-h-[calc(100dvh-4.5rem)]",
        )}
      >
        <div
          ref={toolbarRef}
          className="sticky top-0 z-20 flex flex-wrap items-center gap-2 bg-dialog py-3 [@media(max-height:30rem)]:py-1"
        >
          <div className="min-w-48 flex-1">
            <ToolbarSearchField
              id={searchId}
              size="lg"
              label="Search models"
              placeholder="Search models"
              value={filters.search}
              onValueChange={(search) => setFilters({ search })}
            />
          </div>
          <StatusFilter value={filters.status} setFilters={setFilters} />
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" className="px-3" disabled={!rows.length}>
                Actions <ChevronDown aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" aria-label="Actions" className="w-60">
              <DropdownMenuItem
                disabled={rows.every((row) => row.enabled)}
                onSelect={() => setEnabled(rows, true)}
              >
                <CheckCheck aria-hidden /> Turn on {shown}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={rows.every((row) => !row.enabled)}
                onSelect={() => setEnabled(rows, false)}
              >
                <CircleMinus aria-hidden /> Turn off {shown}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={openGroups.size === visibleGroups.length}
                onSelect={() => setAllOpen(true)}
              >
                <ChevronsUpDown aria-hidden /> Expand all providers
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!openGroups.size} onSelect={() => setAllOpen(false)}>
                <ChevronsDownUp aria-hidden /> Collapse all providers
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {isLoading || visibleGroups.length ? (
          <div className="overflow-clip rounded-xl border border-border bg-card">
            {isLoading ? <ModelGroupSkeleton /> : null}
            {visibleGroups.map((group) =>
              group.isLoading ? (
                <ModelGroupSkeleton
                  key={group.key}
                  label={group.runtimeLabel}
                  runtimeKind={group.runtimeKind}
                />
              ) : (
                <ModelGroup
                  key={group.key}
                  group={group}
                  label={labelOf(group)}
                  isOpen={openGroups.has(group.key)}
                  onToggle={toggle}
                  defaultUses={uses}
                  {...actions}
                />
              ),
            )}
          </div>
        ) : null}
        {isLoading || visibleGroups.length ? null : (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-4 py-10 text-center">
            <p role="status" className="text-sm text-pretty wrap-anywhere text-muted-foreground">
              {groups.length
                ? modelListEmptyText(shownFilters, runnerId)
                : "No models yet. Turn on a runtime in Agent runtimes."}
            </p>
            {groups.length ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setFilters(DEFAULT_MODEL_LIST_FILTERS)}
              >
                Show all models
              </Button>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
});
