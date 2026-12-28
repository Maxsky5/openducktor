import { useMemo } from "react";
import {
  TaskArtifactsView,
  type TaskArtifactsViewProps,
} from "@/components/features/task-artifacts/task-artifacts";
import { PANEL_TAB_KIND_RULES, type ToolTabViews } from "@/features/session-panels";
import { AgentStudioGitPanel } from "./agent-studio-git-panel/agent-studio-git-panel";
import type { AgentStudioGitPanelModel } from "./agent-studio-git-panel/types";
import {
  TaskExecutionCiChecksPanel,
  type TaskExecutionCiChecksPanelModel,
} from "./task-execution-ci-checks-panel";
import {
  TaskExecutionCiTabIconOverlay,
  useTaskExecutionCiTabIndicator,
} from "./task-execution-ci-tab-indicator";
import { ciTabAriaLabel } from "./task-execution-ci-tab-indicator-model";
import type { TaskExecutionFileExplorerPanelModel } from "./task-execution-file-explorer-model";
import { TaskExecutionFileExplorerPanel } from "./task-execution-file-explorer-panel";

export type TaskExecutionToolsModel = {
  documentModel: TaskArtifactsViewProps | null;
  gitModel: AgentStudioGitPanelModel;
  fileExplorerModel: TaskExecutionFileExplorerPanelModel;
  ciChecksModel: TaskExecutionCiChecksPanelModel | null;
};

/** The content of each task tool tab, with the CI Checks status on its tab. */
export function useTaskExecutionToolTabs(model: TaskExecutionToolsModel): ToolTabViews {
  const ciTabIndicator = useTaskExecutionCiTabIndicator(model.ciChecksModel?.queryInput);
  const { documentModel, gitModel, fileExplorerModel, ciChecksModel } = model;
  const documentTab = useMemo(
    () => ({
      content: documentModel ? <TaskArtifactsView {...documentModel} /> : null,
    }),
    [documentModel],
  );
  const diffsTab = useMemo(
    () => ({ content: <AgentStudioGitPanel model={gitModel} /> }),
    [gitModel],
  );
  const filesTab = useMemo(
    () => ({ content: <TaskExecutionFileExplorerPanel model={fileExplorerModel} /> }),
    [fileExplorerModel],
  );
  const ciChecksTab = useMemo(
    () => ({
      content: ciChecksModel ? <TaskExecutionCiChecksPanel model={ciChecksModel} /> : null,
      ariaLabel: ciTabAriaLabel(PANEL_TAB_KIND_RULES.ci_checks.label, ciTabIndicator),
      indicator: <TaskExecutionCiTabIconOverlay indicator={ciTabIndicator} />,
    }),
    [ciChecksModel, ciTabIndicator],
  );
  return useMemo(
    () => ({
      document: documentTab,
      diffs: diffsTab,
      files: filesTab,
      ci_checks: ciChecksTab,
    }),
    [ciChecksTab, diffsTab, documentTab, filesTab],
  );
}
