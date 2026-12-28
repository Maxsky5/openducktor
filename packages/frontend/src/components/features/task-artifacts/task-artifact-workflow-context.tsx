import type { ResolvedTaskCard, TaskWorkflow } from "@openducktor/workflows";
import type { PropsWithChildren, ReactElement } from "react";
import { createContext, useContext } from "react";
import { useTaskWorkflowContextQuery } from "@openducktor/frontend-core/queries/task-workflow-context";
import { LocalImageRunnerContext } from "@openducktor/frontend-core/queries/local-image-runner";
import { Button } from "@/components/ui/button";

const ArtifactWorkflowContext = createContext<TaskWorkflow | null>(null);
export function TaskArtifactWorkflowScope({
  workspaceId,
  taskId,
  task,
  children,
}: PropsWithChildren<{
  workspaceId: string;
  taskId: string;
  task?: ResolvedTaskCard | undefined;
}>): ReactElement {
  const query = useTaskWorkflowContextQuery({ workspaceId }, taskId, !task);
  if (task && task.id !== taskId)
    throw new Error("Artifact workflow does not match this task. Reload the task.");
  const owner = task ?? query.data;
  if (!task && query.error)
    return (
      <div role="alert" className="p-4 text-sm">
        <p>{query.error.message}</p>
        <Button variant="outline" onClick={() => void query.refetch()}>
          Reload task workflow
        </Button>
      </div>
    );
  if (!owner)
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Loading task workflow...
      </p>
    );
  return (
    <ArtifactWorkflowContext.Provider value={owner.taskWorkflow}>
      <LocalImageRunnerContext value={owner.runnerId}>{children}</LocalImageRunnerContext>
    </ArtifactWorkflowContext.Provider>
  );
}
export const useArtifactWorkflow = (): TaskWorkflow => {
  const taskWorkflow = useContext(ArtifactWorkflowContext);
  if (!taskWorkflow) throw new Error("Artifact controls require the task workflow.");
  return taskWorkflow;
};
