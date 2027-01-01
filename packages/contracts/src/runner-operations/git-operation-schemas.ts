import { z } from "zod";
import {
  fileStatusSchema,
  gitBranchSchema,
  gitCurrentBranchSchema,
  gitMergeMethodSchema,
  gitPushBranchResultSchema,
  gitReadContextSchema,
  gitTargetBranchSchema,
} from "../git-schemas";
import { branchUpdateOutcomeSchema } from "../branch-auto-update-schemas";
import type { RunnerLinkOperationSchema } from "./runner-operation-base";

// The operations of `GitPort` of the host, and the coarse Git operations of the server. Each port
// schema has the shape of the port type, so the remote port of the server and the real port of the
// runner keep the same values.

const readContext = gitReadContextSchema.optional();
const paths = z.array(z.string());

const gitCheckoutSchema = z.object({ root: z.string(), commonDirectory: z.string() });

const gitFileStatusSchema = fileStatusSchema.extend({ originalPath: z.string().exactOptional() });

const boundGitPublicationSchema = z.object({
  repoPath: z.string(),
  sourceRef: z.string(),
  sourceOid: z.string(),
  targetRef: z.string(),
  remote: z.string(),
  endpoints: z.array(z.object({ identity: z.string(), label: z.string(), url: z.string() })),
});

/** The progress of a bound publication push: the outcome for each destination. */
export const gitPublicationProgressSchema = z.object({
  sourceOid: z.string(),
  targetRef: z.string(),
  destinations: z.array(
    z.object({
      identity: z.string(),
      outcome: z.enum(["not_issued", "refused", "confirmed", "uncertain"]),
    }),
  ),
});

/** The values of `GitMergeBranchRequest` without its callbacks. */
const gitMergeBranchRequestSchema = z.object({
  sourceBranch: z.string(),
  targetBranch: z.string(),
  /** The local branch that gets the merge. An older server sends only `targetBranch`. */
  localTargetBranch: z.string().exactOptional(),
  sourceWorkingDirectory: z.string().exactOptional(),
  method: gitMergeMethodSchema,
  squashCommitMessage: z.string().exactOptional(),
});

/** An event of `git.mergeBranch`, in place of the callbacks of `GitMergeBranchRequest`. */
export const gitMergeBranchEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("workIssued") }),
  z.object({
    kind: z.literal("applied"),
    targetOid: z.string(),
    /** The target commit before the merge. An older runner does not send it. */
    previousOid: z.string().exactOptional(),
  }),
]);

const workingDir = { workingDir: z.string() };
const repoPath = { repoPath: z.string() };

export const GIT_OPERATIONS = {
  /**
   * Fetches one remote of a repository through the shared fetch of the runner, which the Git panel
   * also uses. Without `force`, a remote that a fetch of the last 5 minutes updated is fresh.
   */
  "git.fetchRemoteShared": {
    input: z.strictObject({ ...repoPath, remote: z.string(), force: z.boolean() }),
    result: z.discriminatedUnion("outcome", [
      z.object({ outcome: z.literal("fetched"), output: z.string() }),
      z.object({ outcome: z.literal("fresh") }),
    ]),
    cancellable: true,
  },
  /**
   * Fetches the remote of a target branch, then moves its local branch forward in the checkout.
   * The branch moves only with a fast-forward, and only when no local work is in its way. A cancel
   * never stops Git while it changes the files.
   */
  "git.updateTargetBranch": {
    input: z.strictObject({ ...repoPath, targetBranch: gitTargetBranchSchema }),
    result: branchUpdateOutcomeSchema,
    cancellable: true,
  },
  "git.readPublicationTarget": {
    input: z.strictObject({
      repoPath: z.string(),
      sourceRef: z.string(),
      remote: z.string(),
      targetRef: z.string(),
    }),
    result: boundGitPublicationSchema,
    access: "read",
  },
  "git.isGitRepository": {
    input: z.strictObject({ path: z.string() }),
    result: z.boolean(),
    access: "read",
    cancellable: true,
  },
  "git.readCheckout": {
    input: z.strictObject({ directory: z.string(), readContext }),
    result: gitCheckoutSchema.nullable(),
    access: "read",
  },
  "git.isRegisteredWorktree": {
    input: z.strictObject({ ...repoPath, worktreePath: z.string(), readContext }),
    result: z.boolean(),
    access: "read",
  },
  "git.listWorktrees": {
    input: z.strictObject(repoPath),
    result: z.array(z.object({ worktreePath: z.string(), branch: z.string().nullable() })),
    access: "read",
  },
  "git.referenceExists": {
    input: z.strictObject({ ...workingDir, reference: z.string() }),
    result: z.boolean(),
    access: "read",
  },
  /** Tells if a commit has every commit of a local branch. */
  "git.isBranchIncluded": {
    input: z.strictObject({
      ...repoPath,
      branch: z.string().min(1),
      /** The full object ID of the commit. */
      commitOid: z.string().regex(/^[0-9a-f]{40,64}$/i),
    }),
    result: z.boolean(),
    access: "read",
  },
  "git.listRemotes": {
    input: z.strictObject(workingDir),
    result: z.array(z.object({ name: z.string(), url: z.string() })),
    access: "read",
    cancellable: true,
  },
  "git.listRemoteEndpoints": {
    input: z.strictObject(workingDir),
    result: z.array(z.object({ name: z.string(), fetchUrls: paths, pushUrls: paths })),
    access: "read",
  },
  "git.listBranches": {
    input: z.strictObject({ ...workingDir, remote: z.string().min(1).optional() }),
    result: z.array(gitBranchSchema),
    access: "read",
  },
  "git.readBranchRefs": {
    input: z.strictObject(repoPath),
    result: z.object({
      remotes: paths,
      branches: z.array(gitBranchSchema),
      remoteHeads: z.record(z.string(), z.string()),
      head: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("branch"), name: z.string() }),
        z.object({ kind: z.literal("unborn"), name: z.string() }),
        z.object({ kind: z.literal("detached") }),
      ]),
    }),
    access: "read",
  },
  "git.getCurrentBranch": {
    input: z.strictObject({ ...workingDir, readContext }),
    result: gitCurrentBranchSchema,
    access: "read",
  },
  "git.getStatus": {
    input: z.strictObject({ ...workingDir, readContext }),
    result: z.array(gitFileStatusSchema),
    access: "read",
  },
  /**
   * The runner reports the events of `gitMergeBranchEventSchema` that the flags ask for. The
   * flags keep the work of the callbacks that the caller did not give.
   */
  "git.mergeBranch": {
    input: z.strictObject({
      ...workingDir,
      request: gitMergeBranchRequestSchema,
      reportWorkIssued: z.boolean(),
      reportApplied: z.boolean(),
    }),
    result: z.discriminatedUnion("outcome", [
      z.object({ outcome: z.literal("merged"), output: z.string() }),
      z.object({ outcome: z.literal("up_to_date"), output: z.string() }),
      z.object({ outcome: z.literal("conflicts"), conflictedFiles: paths, output: z.string() }),
    ]),
    event: gitMergeBranchEventSchema,
  },
  "git.listRefTips": {
    input: z.strictObject({ ...repoPath, patterns: paths }),
    result: z.array(
      z.object({
        ref: z.string(),
        oid: z.string(),
        treeOid: z.string(),
        worktreePath: z.string().nullable(),
      }),
    ),
    access: "read",
  },
  "git.pushBranch": {
    input: z.strictObject({
      ...workingDir,
      branch: z.string(),
      options: z
        .object({
          remote: z.string().exactOptional(),
          setUpstream: z.boolean().exactOptional(),
          forceWithLease: z.boolean().exactOptional(),
        })
        .optional(),
    }),
    result: gitPushBranchResultSchema,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
