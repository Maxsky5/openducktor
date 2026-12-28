import { z } from "zod";
import { nullableToOptional } from "./string-schemas";
import { directMergeRecordSchema, gitTargetBranchSchema, pullRequestSchema } from "./git-schemas";
import { agentSessionRecordSchema } from "./session-schemas";
import { workflowArtifactIdSchema, workflowIdSchema } from "./workflow-condition-schemas";

/** A stored workflow artifact. Only a review has a verdict. */
export const taskMetadataArtifactSchema = z.object({
  markdown: z.string().default(""),
  verdict: workflowIdSchema.optional(),
  updatedAt: nullableToOptional(z.string()),
  revision: nullableToOptional(z.number().int().nonnegative()),
  error: nullableToOptional(z.string()),
});
export type TaskMetadataArtifact = z.infer<typeof taskMetadataArtifactSchema>;

export const taskMetadataPayloadSchema = z.object({
  /** The stored workflow artifacts keyed by artifact code. */
  artifacts: z.record(workflowArtifactIdSchema, taskMetadataArtifactSchema).default({}),
  targetBranch: nullableToOptional(gitTargetBranchSchema),
  pullRequest: nullableToOptional(pullRequestSchema),
  directMerge: nullableToOptional(directMergeRecordSchema),
  agentSessions: z.array(agentSessionRecordSchema).default([]),
});
export type TaskMetadataPayload = z.infer<typeof taskMetadataPayloadSchema>;
