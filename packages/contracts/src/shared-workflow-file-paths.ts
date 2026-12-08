import { z } from "zod";

/** The folder of shared workflow files, relative to the checkout root. */
export const SHARED_WORKFLOWS_DIRECTORY = ".openducktor/workflows";
export const SHARED_WORKFLOW_FILE_SUFFIX = ".workflow.yaml";

/** The file of workflow `workflowId` in the shared workflow folder, relative to the checkout root. */
export const sharedWorkflowFilePath = (workflowId: string): string =>
  `${SHARED_WORKFLOWS_DIRECTORY}/${workflowId}${SHARED_WORKFLOW_FILE_SUFFIX}`;

/**
 * A file directly in the shared workflow folder, relative to the checkout root, as a review names
 * it. The host lists no file whose name starts with a dot.
 */
export const sharedWorkflowFilePathSchema = z
  .string()
  .regex(/^\.openducktor\/workflows\/[^./\\][^/\\]*\.workflow\.yaml$/u, {
    message: `Use the path of a file in ${SHARED_WORKFLOWS_DIRECTORY}.`,
  });
