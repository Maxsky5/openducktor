import { runnerWorkspaceRefSchema } from "./workspace-id-schemas";
import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import {
  agentModelDefaultSchema,
  namingModelSchema,
  repoAgentDefaultsSchema,
} from "./config-schemas";
import { azureDevOpsConnectionStateSchema } from "./azure-devops-schemas";
import { gitlabRepositorySchema } from "./gitlab-schemas";
import {
  gitBranchSchema,
  gitProviderConfigSchema,
  gitProviderHealthSchema,
  gitRepositoryDefaultBranchSchema,
  gitTargetBranchSchema,
  knownGitProviderIdSchema,
  workspaceRecordSchema,
} from "./git-schemas";

export const workspaceProviderSetupSelectionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("incomplete"), providerId: knownGitProviderIdSchema }),
  z.strictObject({
    kind: z.literal("configured"),
    config: gitProviderConfigSchema.refine(
      (config) => knownGitProviderIdSchema.safeParse(config.id).success,
      "Choose GitHub, GitLab, or Azure DevOps.",
    ),
  }),
]);
export type WorkspaceProviderSetupSelection = z.infer<typeof workspaceProviderSetupSelectionSchema>;
export const workspaceProviderSetupRefSchema = z.strictObject({
  setupId: z.string().uuid(),
  revision: z.number().int().nonnegative(),
});
export type WorkspaceProviderSetupRef = z.infer<typeof workspaceProviderSetupRefSchema>;
const folderSource = z.strictObject({
  kind: z.literal("folder"),
  repoPath: z.string().trim().min(1),
});
const cloneSource = z.strictObject({
  kind: z.literal("clone"),
  destination: z.string().trim().min(1),
});
export const cloneUrlSchema = z
  .string()
  .trim()
  .min(1)
  .refine((raw) => {
    if (/[\s\\\0?#]/u.test(raw) || /(?:^|\/)\.{1,2}(?:\/|$)/u.test(raw)) return false;
    const ssh = /^git@([a-z0-9.-]+):(.+)$/iu.exec(raw);
    if (ssh) return !ssh[1]?.startsWith("-") && !ssh[2]?.startsWith("/");
    if (!/^(?:https|ssh):\/\//u.test(raw)) return false;
    try {
      const url = new URL(raw);
      return Boolean(
        url.hostname &&
        !url.hostname.startsWith("-") &&
        url.pathname.length > 1 &&
        !url.password &&
        (url.protocol === "ssh:"
          ? url.username === "git"
          : !url.username && !raw.slice(8).split("/")[0]?.includes("@")),
      );
    } catch {
      return false;
    }
  }, "Use a Git HTTPS or SSH URL without embedded credentials, query or fragment.");

export const cloneRepositorySchema = z.strictObject({
  provider: z.enum(["github", "gitlab", "azure_devops"]),
  url: cloneUrlSchema,
});
export type CloneRepository = z.infer<typeof cloneRepositorySchema>;
export const workspaceProviderSetupBeginSchema = z.discriminatedUnion("kind", [
  folderSource.extend({ runnerId: runnerIdSchema }),
  cloneSource.extend({ runnerId: runnerIdSchema, repository: cloneRepositorySchema }),
]);
export type WorkspaceProviderSetupBegin = z.infer<typeof workspaceProviderSetupBeginSchema>;
export const workspaceCheckoutAttachSchema = runnerWorkspaceRefSchema.extend({
  source: z.discriminatedUnion("kind", [folderSource, cloneSource]),
});
export type WorkspaceCheckoutAttach = z.infer<typeof workspaceCheckoutAttachSchema>;
export const workspaceProviderSetupSetSchema = workspaceProviderSetupRefSchema.extend({
  selection: workspaceProviderSetupSelectionSchema,
});
export const workspaceProviderSetupSessionSchema = workspaceProviderSetupRefSchema.extend({
  runnerId: runnerIdSchema,
  repoPath: z.string().min(1),
});
export type WorkspaceProviderSetupSession = z.infer<typeof workspaceProviderSetupSessionSchema>;
const candidateSchema = z.strictObject({
  config: gitProviderConfigSchema,
  remoteNames: z.array(z.string()),
});
export const workspaceProviderSetupDetectionSchema = z.strictObject({
  outcome: z.enum(["detected", "ambiguous", "none"]),
  candidates: z.array(candidateSchema),
  /** The GitLab project that the origin remote names, for any host. */
  gitlabOrigin: gitlabRepositorySchema.nullable(),
});
export type WorkspaceProviderSetupDetection = z.infer<typeof workspaceProviderSetupDetectionSchema>;
export const workspaceProviderSetupStatusSchema = z.strictObject({
  health: gitProviderHealthSchema.nullable(),
  connection: azureDevOpsConnectionStateSchema.nullable(),
});
export type WorkspaceProviderSetupStatus = z.infer<typeof workspaceProviderSetupStatusSchema>;
export const workspaceProviderSetupGithubSchema = z.strictObject({
  executablePath: z.string().nullable(),
  version: z.string().nullable(),
  authenticated: z.boolean(),
  account: z.string().nullable(),
  reason: z.string().nullable(),
});
export type WorkspaceProviderSetupGithub = z.infer<typeof workspaceProviderSetupGithubSchema>;
export const workspaceProviderSetupTargetBranchesSchema = z.strictObject({
  repositoryDefault: gitRepositoryDefaultBranchSchema,
  branches: z.array(gitBranchSchema),
});
export type WorkspaceProviderSetupTargetBranches = z.infer<
  typeof workspaceProviderSetupTargetBranchesSchema
>;
export const workspaceProviderSetupCommitSchema = workspaceProviderSetupRefSchema.extend({
  workspaceId: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  workspaceName: z.string().trim().min(1),
  abbreviation: z.string().optional(),
  tileColor: z.string().optional(),
  defaultTargetBranch: gitTargetBranchSchema,
  defaultModel: agentModelDefaultSchema.optional(),
  namingModel: namingModelSchema.optional(),
  agentDefaults: repoAgentDefaultsSchema,
});
export type WorkspaceProviderSetupCommit = z.infer<typeof workspaceProviderSetupCommitSchema>;
export const workspaceProviderSetupProgressSchema = z.strictObject({
  workspace: workspaceRecordSchema.nullable(),
  registrationSaved: z.boolean(),
  settingsSaved: z.boolean(),
  credentialsSaved: z.boolean(),
  phase: z.enum(["validate", "settings", "credentials", "complete"]),
  error: z.string().nullable(),
});
export type WorkspaceProviderSetupProgress = z.infer<typeof workspaceProviderSetupProgressSchema>;
export const workspaceProviderSetupProgressReadSchema = workspaceProviderSetupSessionSchema.extend({
  selection: workspaceProviderSetupSelectionSchema,
  progress: workspaceProviderSetupProgressSchema,
});
