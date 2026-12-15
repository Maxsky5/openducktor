import {
  type AgentRuntimes,
  isDefaultRuntimeProfileId,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import { Plus } from "lucide-react";
import type { KeyboardEvent, ReactElement } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { sortRuntimeProfiles } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { AntigravityPolicySettings } from "./settings-antigravity-policy";
import { ClaudePolicySection } from "./settings-claude-policy-section";
import { codexConfigWithDefaults } from "./settings-codex-policy-fields";
import { CodexSettings } from "./settings-codex-policy-section";
import { OpenCodePermissionsSettings } from "./settings-opencode-permissions";
import {
  createDraftRuntimeProfile,
  type RuntimeProfileValidation,
} from "./settings-runtime-profiles-model";

const formatRuntimeKindEnabledLabel = (enabledCount: number): string => {
  if (enabledCount > 1) return `${enabledCount} enabled`;
  if (enabledCount === 1) return "Enabled";
  return "Disabled";
};

type RuntimeKindSidebarProps = {
  sortedRuntimeDefinitions: RuntimeDescriptor[];
  selectedKind: RuntimeKind;
  selectedProfileId: RuntimeProfileId | undefined;
  selectedKindLabel: string;
  agentRuntimes: AgentRuntimes;
  effectiveProfiles: RuntimeProfileSettings[];
  validationByProfileId?: Readonly<Record<RuntimeProfileId, RuntimeProfileValidation>>;
  supportsRuntimeProfiles?: boolean;
  disabled: boolean;
  onSelectKind: (kind: RuntimeKind) => void;
  onSelectProfile: (kind: RuntimeKind, profileId: RuntimeProfileId) => void;
  onAddProfile: (nextProfile: RuntimeProfileSettings) => void;
};

type SidebarProfileRowProps = {
  profile: RuntimeProfileSettings;
  definitionLabel: string;
  isDefault: boolean;
  isSelected: boolean;
  hasErrors: boolean;
  disabled: boolean;
  onSelect: () => void;
};

function SidebarProfileRow({
  profile,
  definitionLabel,
  isDefault,
  isSelected,
  hasErrors,
  disabled,
  onSelect,
}: SidebarProfileRowProps): ReactElement {
  const statusDotClass = hasErrors
    ? "bg-destructive"
    : profile.enabled
      ? "bg-green-500"
      : "bg-muted-foreground/35";
  let suffix: string | null = null;
  if (!profile.enabled) {
    suffix = "Off";
  } else if (isDefault) {
    suffix = "Default";
  }

  return (
    <Button
      type="button"
      variant={isSelected ? "accent" : "ghost"}
      size="sm"
      aria-current={isSelected ? "true" : undefined}
      title={profile.name.trim() || definitionLabel}
      disabled={disabled}
      className={cn(
        "h-8 justify-between gap-2 px-2.5 text-left text-xs font-normal focus-visible:ring-inset max-lg:min-w-24 max-lg:max-w-full max-lg:shrink lg:w-full",
        isSelected && "font-medium",
        hasErrors && !isSelected && "text-destructive",
      )}
      onClick={onSelect}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", statusDotClass)} />
        <span className="truncate">{profile.name.trim() || definitionLabel}</span>
      </span>
      {suffix ? (
        <span className="shrink-0 text-[11px] font-normal text-muted-foreground max-lg:sr-only">
          {suffix}
        </span>
      ) : null}
    </Button>
  );
}

function moveRuntimeTab(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const list = event.currentTarget.closest('[role="tablist"]');
  if (!list) return;
  const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const current = tabs.indexOf(event.currentTarget);
  const last = tabs.length - 1;
  let next: number;
  switch (event.key) {
    case "ArrowUp":
    case "ArrowLeft":
      next = current === 0 ? last : current - 1;
      break;
    case "ArrowDown":
    case "ArrowRight":
      next = current === last ? 0 : current + 1;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = last;
      break;
    default:
      return;
  }
  event.preventDefault();
  tabs[next]!.focus();
  tabs[next]!.click();
}

export function RuntimeKindSidebar({
  sortedRuntimeDefinitions,
  selectedKind,
  selectedProfileId,
  selectedKindLabel,
  agentRuntimes,
  effectiveProfiles,
  validationByProfileId,
  supportsRuntimeProfiles = true,
  disabled,
  onSelectKind,
  onSelectProfile,
  onAddProfile,
}: RuntimeKindSidebarProps): ReactElement {
  return (
    <aside
      aria-label="Agent runtimes"
      className="flex min-h-0 min-w-0 gap-2 border-b border-border bg-pane p-2 max-lg:items-start lg:h-full lg:flex-col lg:gap-3 lg:border-r lg:border-b-0 lg:p-3"
    >
      <p className="hidden shrink-0 text-xs font-medium text-muted-foreground lg:block">Runtime</p>

      <div
        className="grid min-h-0 min-w-0 flex-1 grid-cols-4 gap-1 overflow-auto max-lg:max-h-32 lg:flex lg:flex-col"
        role="tablist"
        aria-label="Agent runtimes"
      >
        {sortedRuntimeDefinitions.map((definition) => {
          const runtimeKind = definition.kind;
          const kindProfiles = sortRuntimeProfiles(
            effectiveProfiles.filter((profile) => profile.runtimeKind === runtimeKind),
            undefined,
            { preserveOrder: true },
          );
          const hasMultipleProfiles = kindProfiles.length > 1;
          const enabledCount = kindProfiles.filter((profile) => profile.enabled).length;
          const enabled = enabledCount > 0;
          const hasKindErrors = kindProfiles.some(
            (profile) => (validationByProfileId?.[profile.id]?.errors.length ?? 0) > 0,
          );
          const statusLabel = formatRuntimeKindEnabledLabel(enabledCount);
          const tabId = `agent-runtime-tab-${definition.kind}`;
          const panelId = `agent-runtime-panel-${definition.kind}`;
          const isSelectedKind = selectedKind === definition.kind;
          const highlightKindRow = isSelectedKind && !hasMultipleProfiles;
          const activeProfileId =
            kindProfiles.find((profile) => profile.id === selectedProfileId)?.id ??
            kindProfiles[0]?.id;

          return (
            <div key={definition.kind} className="flex min-w-0 flex-col max-lg:contents">
              <Button
                id={tabId}
                type="button"
                role="tab"
                aria-controls={panelId}
                aria-selected={isSelectedKind}
                title={`${definition.label} · ${statusLabel}`}
                tabIndex={isSelectedKind ? 0 : -1}
                onKeyDown={moveRuntimeTab}
                variant={highlightKindRow ? "accent" : "ghost"}
                className={cn(
                  "h-9 w-full justify-between gap-2 px-2.5 text-left focus-visible:ring-inset max-lg:px-1.5 max-lg:gap-1 max-sm:justify-center",
                  highlightKindRow && "[--background:var(--sidebar-accent)]",
                  isSelectedKind && hasMultipleProfiles && "max-lg:bg-selected-surface",
                )}
                disabled={disabled}
                onClick={() => onSelectKind(definition.kind)}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    data-runtime-logo={runtimeKind}
                    className="relative flex size-4 shrink-0 items-center justify-center"
                  >
                    <AgentRuntimeIcon runtimeKind={runtimeKind} className="size-4" />
                    {hasKindErrors && !hasMultipleProfiles ? (
                      <span
                        aria-hidden="true"
                        className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-destructive"
                      />
                    ) : null}
                  </span>
                  <span className="truncate text-sm max-sm:sr-only">{definition.label}</span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-normal text-muted-foreground">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 rounded-full",
                      enabled ? "bg-green-500" : "bg-muted-foreground/35",
                    )}
                  />
                  <span className="max-xl:sr-only">{statusLabel}</span>
                </span>
              </Button>

              {hasMultipleProfiles ? (
                <div
                  role="group"
                  aria-label={`${definition.label} profiles`}
                  className={cn(
                    "mt-0.5 flex gap-0.5 border-border max-lg:order-last max-lg:col-span-full max-lg:overflow-x-auto lg:ml-4 lg:flex-col lg:border-l lg:pl-2.5",
                    !isSelectedKind && "max-lg:hidden",
                  )}
                >
                  {kindProfiles.map((profile) => (
                    <SidebarProfileRow
                      key={profile.id}
                      profile={profile}
                      definitionLabel={definition.label}
                      isDefault={isDefaultRuntimeProfileId(runtimeKind, profile.id)}
                      isSelected={isSelectedKind && activeProfileId === profile.id}
                      hasErrors={(validationByProfileId?.[profile.id]?.errors.length ?? 0) > 0}
                      disabled={disabled}
                      onSelect={() => onSelectProfile(runtimeKind, profile.id)}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {supportsRuntimeProfiles ? (
        <div className="shrink-0 lg:border-t lg:border-border/60 lg:pt-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full max-lg:size-9 max-lg:p-0"
            title={`Add ${selectedKindLabel} profile`}
            disabled={disabled}
            onClick={() =>
              onAddProfile(
                createDraftRuntimeProfile(selectedKind, effectiveProfiles, agentRuntimes),
              )
            }
          >
            <Plus data-icon="inline-start" className="size-3.5" />
            <span className="max-lg:sr-only">Add {selectedKindLabel} profile</span>
          </Button>
        </div>
      ) : null}
    </aside>
  );
}

type RuntimePolicyPanelProps = {
  kind: RuntimeKind;
  agentRuntimes: AgentRuntimes;
  disabled: boolean;
  requiresClaudeDangerAcknowledgement: boolean;
  isClaudeDangerAcknowledged: boolean;
  onClaudeDangerAcknowledgedChange: (value: boolean) => void;
  requiresCodexDangerAcknowledgement: boolean;
  isCodexDangerAcknowledged: boolean;
  onCodexDangerAcknowledgedChange: (acknowledged: boolean) => void;
  onUpdateAgentRuntimes: (updater: (current: AgentRuntimes) => AgentRuntimes) => void;
};

export function RuntimePolicyPanel({
  kind,
  agentRuntimes,
  disabled,
  requiresClaudeDangerAcknowledgement,
  isClaudeDangerAcknowledged,
  onClaudeDangerAcknowledgedChange,
  requiresCodexDangerAcknowledgement,
  isCodexDangerAcknowledged,
  onCodexDangerAcknowledgedChange,
  onUpdateAgentRuntimes,
}: RuntimePolicyPanelProps): ReactElement | null {
  switch (kind) {
    case "opencode":
      return (
        <OpenCodePermissionsSettings
          config={agentRuntimes.opencode}
          disabled={disabled}
          onUpdate={(updater) =>
            onUpdateAgentRuntimes((current) => ({
              ...current,
              opencode: updater(current.opencode),
            }))
          }
        />
      );
    case "codex":
      return (
        <CodexSettings
          config={codexConfigWithDefaults(agentRuntimes.codex)}
          disabled={disabled}
          requiresDangerAcknowledgement={requiresCodexDangerAcknowledgement}
          isDangerAcknowledged={isCodexDangerAcknowledged}
          onDangerAcknowledgedChange={onCodexDangerAcknowledgedChange}
          onUpdate={(updater) =>
            onUpdateAgentRuntimes((current) => ({
              ...current,
              codex: updater(codexConfigWithDefaults(current.codex)),
            }))
          }
        />
      );
    case "antigravity":
      return (
        <AntigravityPolicySettings
          config={agentRuntimes.antigravity}
          disabled={disabled}
          onUpdate={(updater) =>
            onUpdateAgentRuntimes((current) => ({
              ...current,
              antigravity: updater(current.antigravity),
            }))
          }
        />
      );
    case "claude":
      return (
        <ClaudePolicySection
          config={agentRuntimes.claude}
          disabled={disabled}
          requiresAcknowledgement={requiresClaudeDangerAcknowledgement}
          acknowledged={isClaudeDangerAcknowledged}
          onAcknowledgedChange={onClaudeDangerAcknowledgedChange}
          onChange={(claude) => onUpdateAgentRuntimes((current) => ({ ...current, claude }))}
        />
      );
    default:
      return null;
  }
}
