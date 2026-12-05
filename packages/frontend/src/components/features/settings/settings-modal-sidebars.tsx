import { plural } from "@openducktor/frontend-core/lib/plural";
import { useId, type ReactElement } from "react";
import { WorkspacePicker } from "@/components/features/workspace-picker/workspace-picker";
import type { WorkspacePickerWorkspace } from "@/components/features/workspace-picker/workspace-picker";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { RepositorySectionId, SettingsSectionId } from "./settings-modal-constants";
import { REPOSITORY_SECTIONS, SETTINGS_SECTIONS } from "./settings-modal-constants";
import { useShellPlatform } from "@/lib/shell-platform";
import { Combobox } from "@/components/ui/combobox";

type SettingsSidebarProps = {
  section: SettingsSectionId;
  disabled: boolean;
  errorCountById: Partial<Record<SettingsSectionId, number>>;
  onChange: (next: SettingsSectionId) => void;
};

export function SettingsSidebar({
  section,
  disabled,
  errorCountById,
  onChange,
}: SettingsSidebarProps): ReactElement {
  const labelId = useId();
  const { remoteAccess } = useShellPlatform();
  const sections = SETTINGS_SECTIONS.filter(
    (entry) => entry.id !== "remote-access" || remoteAccess,
  );
  return (
    <aside
      aria-label="Settings sections"
      className="min-h-0 min-w-0 overflow-y-auto border-b border-border bg-pane/50 p-3 md:border-b-0 md:border-r"
    >
      <div className="md:hidden">
        <Label id={labelId} className="sr-only">
          Settings section
        </Label>
        <Combobox
          value={section}
          disabled={disabled}
          searchable={false}
          triggerAriaLabelledBy={labelId}
          triggerClassName="w-full"
          options={sections.map((entry) => ({
            value: entry.id,
            label: errorCountById[entry.id] ? `${entry.label} · Needs attention` : entry.label,
          }))}
          onValueChange={(value) => {
            const entry = sections.find((entry) => entry.id === value);
            if (entry) onChange(entry.id);
          }}
        />
      </div>
      {/* A column of buttons is as wide as its widest label, which sets the width of the sidebar. */}
      <div className="hidden flex-col gap-1 md:flex">
        {sections.map((entry) => {
          const Icon = entry.icon;
          const sectionErrorCount = errorCountById[entry.id] ?? 0;
          return (
            <Button
              key={entry.id}
              type="button"
              variant={section === entry.id ? "accent" : "ghost"}
              aria-current={section === entry.id ? "page" : undefined}
              className="shrink-0 justify-between px-3 sm:w-full"
              disabled={disabled}
              onClick={() => onChange(entry.id)}
              title={
                sectionErrorCount > 0
                  ? `${sectionErrorCount} settings error${sectionErrorCount > 1 ? "s" : ""}`
                  : undefined
              }
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                {/* The error dot sits on the icon, so it does not take the width of the label. */}
                <span className="relative shrink-0">
                  <Icon className="size-4" />
                  {sectionErrorCount > 0 ? (
                    <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-destructive">
                      <span className="sr-only">{plural(sectionErrorCount, "error")}</span>
                    </span>
                  ) : null}
                </span>
                <span className="truncate">{entry.label}</span>
              </span>
            </Button>
          );
        })}
      </div>
    </aside>
  );
}

type RepositorySidebarProps = {
  workspaces: WorkspacePickerWorkspace[];
  selectedWorkspaceId: string | null;
  selectedRepositorySection: RepositorySectionId;
  disabled: boolean;
  selectedRepoPromptValidationErrorCount: number;
  repoPromptErrorCountByWorkspaceId: Record<string, number>;
  onSelectWorkspaceId: (next: string) => void;
  onSelectSection: (next: RepositorySectionId) => void;
};

export function RepositorySidebar({
  workspaces,
  selectedWorkspaceId,
  selectedRepositorySection,
  disabled,
  selectedRepoPromptValidationErrorCount,
  repoPromptErrorCountByWorkspaceId,
  onSelectWorkspaceId,
  onSelectSection,
}: RepositorySidebarProps): ReactElement {
  const repoErrorCountByWorkspaceId: Record<string, number> = {};
  for (const workspace of workspaces) {
    const errorCount = repoPromptErrorCountByWorkspaceId[workspace.workspaceId] ?? 0;
    if (errorCount > 0) {
      repoErrorCountByWorkspaceId[workspace.workspaceId] = errorCount;
    }
  }
  const sectionErrorCountById = new Map<RepositorySectionId, number>([
    ["prompts", selectedRepoPromptValidationErrorCount],
  ]);

  return (
    <aside className="flex min-h-0 flex-col gap-3 border-b border-border bg-pane p-3 lg:overflow-y-auto lg:border-b-0 lg:border-r">
      <div className="space-y-2">
        <Label className="text-xs text-muted-foreground">Repository</Label>
        <WorkspacePicker
          workspaces={workspaces}
          value={selectedWorkspaceId}
          label="Repository"
          placeholder={workspaces.length > 0 ? "Select repository" : "No repository configured"}
          variant="field"
          disabled={disabled || workspaces.length === 0}
          errorCountByWorkspaceId={repoErrorCountByWorkspaceId}
          onValueChange={onSelectWorkspaceId}
        />
      </div>

      <div className="flex gap-1 overflow-x-auto lg:flex-col lg:overflow-visible">
        {REPOSITORY_SECTIONS.map((entry) => {
          const sectionErrorCount = sectionErrorCountById.get(entry.id) ?? 0;
          return (
            <Button
              key={entry.id}
              type="button"
              variant={selectedRepositorySection === entry.id ? "accent" : "ghost"}
              aria-current={selectedRepositorySection === entry.id ? "page" : undefined}
              className="shrink-0 justify-between lg:w-full"
              disabled={disabled}
              onClick={() => onSelectSection(entry.id)}
              title={
                sectionErrorCount > 0
                  ? `${sectionErrorCount} error${sectionErrorCount > 1 ? "s" : ""} in ${entry.label}`
                  : undefined
              }
            >
              <span>{entry.label}</span>
              {sectionErrorCount > 0 ? (
                <span className="ml-2 size-1.5 shrink-0 rounded-full bg-destructive">
                  <span className="sr-only">{plural(sectionErrorCount, "error")}</span>
                </span>
              ) : null}
            </Button>
          );
        })}
      </div>
    </aside>
  );
}
