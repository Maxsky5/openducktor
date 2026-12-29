import {
  workflowArtifactId,
  type TaskArtifactChange,
  type TaskChangeSet,
} from "@openducktor/contracts";

export const changeForTask = (taskId: string): TaskChangeSet => ({
  taskIds: [taskId],
  removedTaskIds: [],
});

export const workflowArtifactChange = (
  taskId: string,
  code: string,
  removed = false,
): TaskArtifactChange => {
  const artifactId = workflowArtifactId(taskId, code);
  return { taskId, artifactIds: [artifactId], removedArtifactIds: removed ? [artifactId] : [] };
};

export const removedArtifactChanges = (
  taskId: string,
  artifactIds: string[],
): TaskArtifactChange[] =>
  artifactIds.length ? [{ taskId, artifactIds, removedArtifactIds: artifactIds }] : [];
