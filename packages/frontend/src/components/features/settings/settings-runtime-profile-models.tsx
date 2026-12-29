import type { AgentModelDescriptor, RuntimeProfileSettings } from "@openducktor/contracts";
import {
  type ModelFilters,
  type ProviderGroup,
  type ProfileModelSelection,
  DEFAULT_MODEL_FILTERS,
  filterModels,
  updateExclusions,
  useProfileModels,
} from "./settings-runtime-models";
import { memo, type Ref, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CheckCheck, ChevronDown, CircleMinus, Ellipsis, TriangleAlert, Undo2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useStableCallback } from "@/lib/use-stable-callback";
import { plural } from "@openducktor/frontend-core/lib/plural";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ROW_BUTTON_CLASS_NAME, ROW_LIST_CLASS_NAME } from "./settings-prompt-rows";
import { RuntimeModelFilters } from "./settings-runtime-model-filters";
import { SwitchIndicator } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { RuntimeProfileAffectedDefault } from "./settings-runtime-profiles-model";

type Props = {
  selection: ProfileModelSelection;
  profile: RuntimeProfileSettings;
  disabled: boolean;
  onUpdateProfile: (updater: (current: RuntimeProfileSettings) => RuntimeProfileSettings) => void;
};
type ChangeEnabled = (enabled: boolean, provider?: ProviderGroup, modelId?: string) => void;

function ModelActions({
  disabled,
  enabled,
  excludedCount,
  group,
  scope,
  total,
  onChange,
}: {
  disabled: boolean;
  enabled: number;
  excludedCount: number;
  group?: ProviderGroup;
  scope: string;
  total: number;
  onChange: ChangeEnabled;
}) {
  const unlisted = excludedCount - (total - enabled);
  const label = group ? `Model actions for ${scope}` : "Bulk actions";
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          disabled={disabled}
          variant={group ? "ghost" : "outline"}
          size={group ? "icon" : "default"}
          className={cn(
            "data-[state=open]:bg-accent",
            !group &&
              "@max-[31rem]:gap-1 @max-[31rem]:px-2 @max-[31rem]:text-xs @max-[24rem]:size-9 @max-[24rem]:p-0",
            group && "size-8 text-muted-foreground hover:text-foreground",
          )}
          aria-label={label}
          title={label}
        >
          {group ? (
            <Ellipsis aria-hidden />
          ) : (
            <>
              <span className="@max-[24rem]:sr-only">Bulk actions</span>
              <ChevronDown className="@max-[24rem]:hidden" aria-hidden />
              <Ellipsis className="@min-[24rem]:hidden" aria-hidden />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label={label} className="w-60">
        <div className="px-2 py-1.5">
          <div className="text-sm font-medium wrap-anywhere">{scope}</div>
          <div className="text-xs text-muted-foreground">
            {plural(total, "model")} {group ? "from this provider" : "in this profile"}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Includes models hidden by filters.</p>
          {unlisted > 0 ? (
            <p className="mt-1.5 text-xs text-muted-foreground">
              Enable all also restores {plural(unlisted, "unavailable model")} if{" "}
              {unlisted === 1 ? "it returns" : "they return"}.
            </p>
          ) : null}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={disabled || excludedCount === 0}
          onSelect={() => onChange(true, group)}
        >
          <CheckCheck aria-hidden /> Enable all
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={disabled || enabled === 0}
          onSelect={() => onChange(false, group)}
        >
          <CircleMinus aria-hidden /> Disable all
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AffectedDefaults({ defaults }: { defaults: RuntimeProfileAffectedDefault[] }) {
  if (!defaults.length) return null;
  const summary =
    defaults.length === 1
      ? "1 saved default uses a disabled model"
      : `${defaults.length} saved defaults use disabled models`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          title={summary}
          aria-label={summary}
          className="gap-1.5 bg-warning-surface px-2 text-warning-muted hover:bg-warning-hover @max-[46rem]:size-8 @max-[46rem]:p-0"
        >
          <TriangleAlert aria-hidden />
          <span className="@max-[46rem]:sr-only">
            {plural(defaults.length, "default")} affected
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={summary}
        className="w-80 max-w-[calc(100vw-2rem)] space-y-2 p-3 text-xs"
      >
        <p className="font-semibold">{summary}</p>
        <ul className="max-h-40 list-inside list-disc space-y-1 overflow-y-auto wrap-anywhere">
          {defaults.map((item) => (
            <li key={JSON.stringify([item.workspaceId, item.scope])}>
              {item.workspaceName} · {item.scope}
            </li>
          ))}
        </ul>
        <p className="text-muted-foreground">
          Enable the models or select other defaults before starting new work.
        </p>
      </PopoverContent>
    </Popover>
  );
}

function showStartIfScrolled(section: HTMLDivElement | null) {
  const toolbar = section?.firstElementChild;
  if (toolbar instanceof HTMLElement && toolbar.offsetTop > 0) {
    section?.scrollIntoView({ block: "start" });
  }
}

const MODEL_ROW_CLASS_NAME = cn(
  ROW_BUTTON_CLASS_NAME,
  "scroll-mt-[calc(var(--model-toolbar)+3rem)] scroll-mb-1",
);

const ModelRow = memo(function ModelRow({
  model: { modelName, modelId },
  provider,
  showId,
  disabled,
  enabled,
  onToggle,
}: {
  model: AgentModelDescriptor;
  provider: string;
  showId: boolean;
  disabled: boolean;
  enabled: boolean;
  onToggle: (checked: boolean, modelId: string) => void;
}) {
  return (
    <li className="[content-visibility:auto] [contain-intrinsic-block-size:auto_2.75rem]">
      <button
        type="button"
        role="switch"
        aria-label={`${modelName} (${modelId}) from ${provider}`}
        title={modelId}
        aria-checked={enabled}
        disabled={disabled}
        onClick={() => onToggle(!enabled, modelId)}
        className={MODEL_ROW_CLASS_NAME}
      >
        <span className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">
          {modelName}
          {showId ? (
            <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
              {modelId}
            </span>
          ) : null}
        </span>
        <SwitchIndicator checked={enabled} />
      </button>
    </li>
  );
});

function ProviderModels({
  group,
  visible,
  disabled,
  onChange,
  multiple,
}: {
  group: ProviderGroup;
  visible: AgentModelDescriptor[];
  disabled: boolean;
  onChange: ChangeEnabled;
  multiple: boolean;
}) {
  const { provider, models, excluded, enabled } = group;
  const onToggle = useStableCallback((checked: boolean, modelId: string) =>
    onChange(checked, group, modelId),
  );
  return (
    <section aria-label={provider}>
      {multiple ? (
        <div className="sticky top-(--model-toolbar) z-10 flex min-h-11 items-center gap-2 bg-dialog py-1">
          <h5 className="min-w-0 flex-1 truncate text-sm font-medium" title={group.providerId}>
            {provider}
          </h5>
          <span className="text-xs text-muted-foreground tabular-nums">
            {enabled} of {models.length} enabled
          </span>
          <ModelActions
            disabled={disabled}
            scope={provider}
            total={models.length}
            enabled={enabled}
            excludedCount={excluded.size}
            group={group}
            onChange={onChange}
          />
        </div>
      ) : null}
      <ul className={ROW_LIST_CLASS_NAME}>
        {visible.map((model) => (
          <ModelRow
            key={model.modelId}
            model={model}
            provider={provider}
            showId={group.duplicateNames.has(model.modelName)}
            disabled={disabled}
            enabled={!excluded.has(model.modelId)}
            onToggle={onToggle}
          />
        ))}
      </ul>
    </section>
  );
}

function moveBeforeRowRemoval(list: HTMLDivElement, search: HTMLInputElement | null) {
  const switches = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="switch"]'));
  const current = switches.findIndex((field) => field === document.activeElement);
  if (current === -1) return;
  (switches[current + 1] ?? switches[current - 1] ?? search)?.focus();
}

function measureModelToolbar(toolbar: HTMLDivElement | null) {
  if (!toolbar) return;
  const observer = new ResizeObserver(() => {
    toolbar.parentElement?.style.setProperty("--model-toolbar", `${toolbar.offsetHeight}px`);
  });
  observer.observe(toolbar);
  return () => observer.disconnect();
}

function ModelSummary({
  catalog: { profileName, enabled, total, excludedCount, defaults, issue, reload, loading },
  disabled,
  expanded,
  trigger,
  onChange,
  onUndo,
}: {
  catalog: ReturnType<typeof useProfileModels>;
  disabled: boolean;
  expanded: boolean;
  trigger: Ref<HTMLButtonElement>;
  onChange: ChangeEnabled;
  onUndo: (() => void) | null;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="@container min-w-0 flex-1 basis-32 space-y-0.5">
        <h4 className="text-sm font-medium">Models</h4>
        {!loading && (
          <p role="status" className="text-xs text-muted-foreground wrap-anywhere">
            {issue ?? (
              <>
                <span className="tabular-nums">
                  {enabled} of {total} enabled
                </span>
                <span className={expanded ? "@max-[17rem]:sr-only" : undefined}>
                  {" "}
                  for chats and subagents.
                </span>
              </>
            )}
          </p>
        )}
      </div>
      <div className="ml-auto flex items-center gap-2 @max-[31rem]:gap-1">
        <AffectedDefaults defaults={defaults} />
        {reload ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => void reload()}
          >
            Reload models
          </Button>
        ) : null}
        {onUndo && !issue ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            title="Undo bulk change"
            className="@max-[46rem]:size-8 @max-[46rem]:p-0"
            disabled={disabled}
            onClick={onUndo}
          >
            <Undo2 aria-hidden /> <span className="@max-[46rem]:sr-only">Undo</span>
          </Button>
        ) : null}
        {expanded && !loading && !issue ? (
          <ModelActions
            disabled={disabled}
            scope={profileName}
            total={total}
            enabled={enabled}
            excludedCount={excludedCount}
            onChange={onChange}
          />
        ) : null}
        {!issue || expanded ? (
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              ref={trigger}
              disabled={disabled}
              variant="outline"
              className={cn("group", expanded && "@max-[35rem]:size-9 @max-[35rem]:p-0")}
            >
              <span className={expanded ? "@max-[35rem]:sr-only" : undefined}>
                {expanded ? "Hide models" : "Choose models"}
              </span>
              <ChevronDown className="group-data-[state=open]:rotate-180" aria-hidden />
            </Button>
          </CollapsibleTrigger>
        ) : null}
      </div>
    </div>
  );
}

function ModelChoices({ selection, profile, disabled, onUpdateProfile }: Props) {
  const catalog = useProfileModels(profile, selection);
  const { providers, issue, loading } = catalog;
  const searchRef = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const section = useRef<HTMLDivElement>(null);
  const [filters, setFilters] = useState(DEFAULT_MODEL_FILTERS);
  const [open, setOpen] = useState(false);
  const [undo, setUndo] = useState<Pick<RuntimeProfileSettings, "disabledModels"> | null>(null);
  const expanded = open && !issue;
  const showModels = expanded && !loading;
  const groups = showModels ? filterModels(providers, filters) : [];

  function changeFilters(next: Partial<ModelFilters>) {
    showStartIfScrolled(section.current);
    setFilters({ ...filters, ...next });
  }

  function undoBulkChange() {
    onUpdateProfile((current) => ({ ...current, ...undo }));
    setUndo(null);
    (searchRef.current ?? trigger.current)?.focus();
  }

  const onChange: ChangeEnabled = (checked, provider, modelId) => {
    if (filters.status === (checked ? "disabled" : "enabled")) {
      if (modelId && section.current) moveBeforeRowRemoval(section.current, searchRef.current);
      else {
        showStartIfScrolled(section.current);
        if (provider) searchRef.current?.focus();
      }
    }
    setUndo(modelId ? null : { disabledModels: profile.disabledModels });
    onUpdateProfile((current) => ({
      ...current,
      disabledModels: updateExclusions(
        current.disabledModels,
        providers,
        checked,
        provider,
        modelId,
      ),
    }));
  };

  return (
    <Collapsible
      ref={section}
      open={expanded}
      onOpenChange={(next) => {
        if (next) section.current?.scrollIntoView({ block: "nearest" });
        else showStartIfScrolled(section.current);
        setOpen(next);
      }}
      className="relative scroll-mb-64 [@media(max-height:43rem)]:scroll-mb-80"
    >
      <div
        ref={measureModelToolbar}
        className="sticky top-0 z-20 space-y-3 bg-dialog py-3 @max-[31rem]:space-y-2 [@media(max-height:30rem)]:space-y-1 [@media(max-height:30rem)]:py-1"
      >
        <ModelSummary
          catalog={catalog}
          disabled={disabled}
          expanded={expanded}
          trigger={trigger}
          onChange={onChange}
          onUndo={undo ? undoBulkChange : null}
        />
        {expanded ? (
          <RuntimeModelFilters
            filters={filters}
            providers={providers}
            disabled={disabled}
            searchRef={searchRef}
            onChange={changeFilters}
          />
        ) : null}
      </div>
      <CollapsibleContent className="space-y-3">
        {groups.map(({ group, visible }) => (
          <ProviderModels
            key={group.providerId}
            group={group}
            visible={visible}
            multiple={providers.length > 1 || catalog.excludedCount > group.excluded.size}
            disabled={disabled}
            onChange={onChange}
          />
        ))}
        {showModels && !groups.length ? (
          <div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-border py-8">
            <p role="status" className="text-sm text-muted-foreground">
              No models match these filters.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => {
                changeFilters(DEFAULT_MODEL_FILTERS);
                searchRef.current?.focus();
              }}
            >
              Clear filters
            </Button>
          </div>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function RuntimeProfileModels(props: Props) {
  const { selection, profile } = props;
  return (
    <section className="border-y border-border py-2" aria-label="Models">
      {profile.disabledModels?.length && selection.snapshot.notice ? (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {selection.snapshot.notice}
        </p>
      ) : null}
      <ModelChoices {...props} />
    </section>
  );
}
