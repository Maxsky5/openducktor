import { WORKSPACE_TILE_ON_CARD } from "@/components/layout/workspace-tile-styles";
import { FileCode2, FileUp, ShieldQuestionMark, Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { ActionMenu } from "@/components/ui/action-menu";
import { cn } from "@/lib/utils";
import { WORKFLOW_LIST_GRID, WORKFLOW_LIST_ROW } from "../workflow-list-grid";
import { useWorkflowRepositories } from "./workflow-repository-context";
import {
  type RepositoryOnlyWorkflow,
  type RepositoryWorkflowFile,
  workflowFileName,
  checkoutKey,
} from "./workflow-repository-model";

/** The name of a valid file is its workflow label. Another file shows its file name. */
const nameOf = (file: RepositoryWorkflowFile): string =>
  file.state === "valid" ? file.label : workflowFileName(file);

/** The workspace of a file, as a badge: "In qa-team-repo", with a shield when it is not trusted. */
function WorkspaceBadge({ workflow }: { workflow: RepositoryOnlyWorkflow }): ReactElement {
  const { workspace, trusted } = workflow;
  const folder = workspace.checkouts[0]?.checkout?.repoPath;
  return (
    <span
      title={trusted ? folder : [folder, "Not trusted."].filter((part) => part).join(". ")}
      className="inline-flex min-w-0 shrink items-center gap-1 rounded-full border border-info-border bg-info-surface py-px pr-1.5 pl-0.5 text-[11px] font-medium text-info-muted"
    >
      <WorkspaceTile
        workspace={workspace}
        size="xs"
        className={cn(WORKSPACE_TILE_ON_CARD, "size-4 rounded-full")}
      />
      <span className="truncate">In {workspace.workspaceName}</span>
      {trusted ? null : (
        <ShieldQuestionMark role="img" aria-label="Not trusted" className="size-3 shrink-0" />
      )}
    </span>
  );
}

function RepositoryOnlyRow({ workflow }: { workflow: RepositoryOnlyWorkflow }): ReactElement {
  const repositories = useWorkflowRepositories();
  const { workspace, file } = workflow;
  const name = nameOf(file);
  return (
    <li className={cn(WORKFLOW_LIST_GRID.repository, WORKFLOW_LIST_ROW, "gap-y-2")}>
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground dark:ring-1 dark:ring-border/(--tile-edge) dark:ring-inset">
          <FileCode2 aria-hidden="true" className="size-4" />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-sm font-medium" title={name}>
              {name}
            </span>
            <WorkspaceBadge workflow={workflow} />
          </div>
          <code className="truncate text-xs text-muted-foreground" title={file.path}>
            {file.path}
          </code>
        </div>
      </div>
      <span />
      <span />
      <span />
      <div className="flex justify-end">
        <ActionMenu
          label={`Actions for ${name} in ${workspace.workspaceName}`}
          commands={
            file.state === "unreadable" || !repositories
              ? []
              : [
                  {
                    label: "Add to library",
                    Icon: FileUp,
                    run: () => repositories.importFile({ mode: "add", workspace, file, name }),
                  },
                  {
                    label: "Remove from repository",
                    Icon: Trash2,
                    destructive: true,
                    run: () => repositories.confirmRemoval({ workspace, name, file }),
                  },
                ]
          }
        />
      </div>
      {file.state === "valid" ? null : (
        <p className="col-span-full text-xs text-destructive-muted">
          {file.problem.message} {file.problem.nextAction}
        </p>
      )}
      {file.state === "unreadable" ? null : (
        <details className="col-span-full text-xs">
          <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">
            Show the file
          </summary>
          <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-muted/40 p-2 font-mono">
            {file.text}
          </pre>
        </details>
      )}
    </li>
  );
}

/**
 * The workflow files without a library workflow, such as the workflows of a teammate: the
 * workspace of each, its problems, its text, Add to library, and Remove from repository.
 */
export function RepositoryOnlyRows({
  workflows,
}: {
  workflows: readonly RepositoryOnlyWorkflow[];
}): ReactElement {
  return (
    <>
      {workflows.map((workflow) => (
        <RepositoryOnlyRow
          key={`${checkoutKey(workflow.workspace)}:${workflow.file.path}`}
          workflow={workflow}
        />
      ))}
    </>
  );
}
