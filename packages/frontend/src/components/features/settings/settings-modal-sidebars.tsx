import type { RunnerSummary } from "@openducktor/contracts";
import { runnerAvailabilitySummary } from "@openducktor/frontend-core/connection/runner-selection";
import { RunnerIcon } from "@/components/features/runners/runner-owner";
import { plural } from "@openducktor/frontend-core/lib/plural";
import type { ReactElement, ReactNode } from "react";
import { WorkspacePicker } from "@/components/features/workspace-picker/workspace-picker";
import type { WorkspacePickerWorkspace } from "@/components/features/workspace-picker/workspace-picker";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { Button } from "@/components/ui/button";
import type { RepositorySectionId, SettingsSectionId } from "./settings-modal-constants";
import { REPOSITORY_SECTIONS, SETTINGS_SECTIONS } from "./settings-modal-constants";
import { useShellPlatform } from "@/lib/shell-platform";
import { SettingsPicker } from "./settings-picker";

type SettingsSidebarProps = {
  runners?: readonly RunnerSummary[] | undefined;
  section: SettingsSectionId;
  disabled: boolean;
  errorCountById: Partial<Record<SettingsSectionId, number>>;
  onChange: (next: SettingsSectionId) => void;
};

function useSettingsSections() {
  const { remoteAccess } = useShellPlatform();
  return SETTINGS_SECTIONS.filter((entry) => entry.id !== "remote-access" || remoteAccess);
}

export function SettingsSectionPicker(props: SettingsSidebarProps): ReactElement {
  const sections = useSettingsSections();
  return (
    <div className="min-w-0 max-w-64 flex-1 md:hidden">
      <SettingsPicker
        label="Settings section"
        items={sections.map(({ id, label }) => ({
          id,
          label,
          errorTitle: props.errorCountById[id] ? "Needs attention" : undefined,
        }))}
        value={props.section}
        disabled={props.disabled}
        onChange={props.onChange}
      />
    </div>
  );
}

export function SettingsSidebar({
  runners,
  section,
  disabled,
  errorCountById,
  onChange,
}: SettingsSidebarProps): ReactElement {
  const sections = useSettingsSections();
  const availability = runnerAvailabilitySummary(runners ?? []);
  return (
    <aside
      aria-label="Settings sections"
      className="hidden min-h-0 min-w-0 flex-col gap-1 overflow-y-auto border-r border-border bg-pane/50 p-3 md:flex"
    >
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
              <span
                className="relative inline-flex shrink-0"
                title={entry.id === "runners" ? availability?.label : undefined}
              >
                {entry.id === "runners" ? (
                  <RunnerIcon status={availability?.indicator} className="size-4" />
                ) : (
                  <Icon className="size-4" />
                )}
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
    </aside>
  );
}

type RepositorySidebarProps = {
  fileSource: ReactNode;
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
  fileSource,
  workspaces,
  selectedWorkspaceId,
  selectedRepositorySection,
  disabled,
  selectedRepoPromptValidationErrorCount,
  repoPromptErrorCountByWorkspaceId,
  onSelectWorkspaceId,
  onSelectSection,
}: RepositorySidebarProps): ReactElement {
  const onlyWorkspace =
    workspaces.length === 1 && workspaces[0]?.workspaceId === selectedWorkspaceId
      ? workspaces[0]
      : null;
  const repoErrorCountByWorkspaceId: Record<string, number> = {};
  for (const workspace of workspaces) {
    const errorCount = repoPromptErrorCountByWorkspaceId[workspace.workspaceId] ?? 0;
    if (errorCount > 0) {
      repoErrorCountByWorkspaceId[workspace.workspaceId] = errorCount;
    }
  }
  const sections = REPOSITORY_SECTIONS.map(({ id, label }) => ({
    id,
    label,
    errorTitle:
      id === "prompts" && selectedRepoPromptValidationErrorCount > 0
        ? plural(selectedRepoPromptValidationErrorCount, "error")
        : undefined,
  }));

  return (
    <aside className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto border-b border-border bg-pane p-3 lg:border-b-0 lg:border-r">
      {onlyWorkspace ? (
        <div className="flex h-9 min-w-0 shrink-0 items-center gap-2 px-2 text-sm font-medium">
          <WorkspaceTile workspace={onlyWorkspace} size="xs" className="shadow-none" />
          <span className="truncate" title={onlyWorkspace.workspaceName}>
            <span className="sr-only">Repository </span>
            {onlyWorkspace.workspaceName}
          </span>
        </div>
      ) : (
        <WorkspacePicker
          workspaces={workspaces}
          value={selectedWorkspaceId}
          label="Repository"
          placeholder={workspaces.length > 0 ? "Select repository" : "No repository configured"}
          variant="inline"
          className="h-9 w-full shrink-0 justify-between px-2 text-sm font-medium"
          disabled={disabled || workspaces.length === 0}
          errorCountByWorkspaceId={repoErrorCountByWorkspaceId}
          onValueChange={onSelectWorkspaceId}
        />
      )}
      <nav
        aria-label="Repository sections"
        className="flex min-w-0 flex-wrap gap-1 border-t border-border pt-3 lg:flex-col lg:flex-nowrap"
      >
        {sections.map((entry) => {
          return (
            <Button
              key={entry.id}
              type="button"
              variant={selectedRepositorySection === entry.id ? "accent" : "ghost"}
              aria-current={selectedRepositorySection === entry.id ? "page" : undefined}
              className="h-8 shrink-0 justify-between px-2 text-xs lg:h-9 lg:w-full lg:px-3 lg:text-sm"
              disabled={disabled}
              onClick={() => onSelectSection(entry.id)}
              title={entry.errorTitle ? `${entry.errorTitle} in ${entry.label}` : undefined}
            >
              <span>{entry.label}</span>
              {entry.errorTitle ? (
                <span className="ml-2 size-1.5 shrink-0 rounded-full bg-destructive">
                  <span className="sr-only">{entry.errorTitle}</span>
                </span>
              ) : null}
            </Button>
          );
        })}
      </nav>
      {fileSource}
    </aside>
  );
}
