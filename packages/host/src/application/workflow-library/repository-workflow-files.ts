import {
  formatProblemPath,
  SHARED_WORKFLOWS_DIRECTORY,
  SHARED_WORKFLOW_FILE_SUFFIX,
  repositoryRoleId,
  repositoryWorkflowId,
  type AgentRoleDefinition,
  type CompiledWorkflowDefinition,
  type SharedFileProblem,
  type SharedWorkflowFileReview,
  type WorkflowDocument,
  type WorkflowFile,
} from "@openducktor/contracts";
import {
  BUILTIN_ROLES,
  BUILTIN_WORKFLOW_ID,
  checkWorkflowDocument,
  checkWorkflowRole,
  definitionOfDocument,
  renameWorkflowElement,
  roleFromInput,
} from "@openducktor/workflows";
import { Effect } from "effect";
import {
  type CheckoutFiles,
  problemOfFileError,
  type RepositoryFileError,
  type RepositoryFilesPort,
} from "../../ports/repository-files-port";
import type { RepositoryWorkflowBundle } from "../../ports/task-workflow-port";
import { parseWorkflowFile } from "./workflow-file-codec";

export type RepositoryWorkflowFiles = {
  readonly bundles: readonly RepositoryWorkflowBundle[];
  readonly reviews: readonly SharedWorkflowFileReview[];
};

const BUILTIN_ROLE_IDS = new Set<string>(BUILTIN_ROLES.map(({ id }) => id));

/** A file that OpenDucktor read, with its text and revision. */
type ReadText = { readonly path: string; readonly text: string; readonly revision: string };

type ReadFile =
  | (ReadText & { readonly file: WorkflowFile })
  | (ReadText & { readonly state: "invalid"; readonly problem: SharedFileProblem })
  | { readonly path: string; readonly state: "unreadable"; readonly problem: SharedFileProblem };

const problem = (path: string, message: string, nextAction: string): SharedFileProblem => ({
  path,
  message,
  nextAction,
});

/** The result of a workflow folder that OpenDucktor cannot read. */
export const unreadableWorkflowFiles = (error: RepositoryFileError): RepositoryWorkflowFiles => ({
  bundles: [],
  reviews: [{ state: "unreadable", path: error.path, problem: problemOfFileError(error) }],
});

/**
 * The bundle of a parsed file: the workflow gets its host ID and each bundled role gets a host ID,
 * so the file cannot reach the settings or permissions of a host workflow or role with the same ID.
 */
const bundleOf = (
  workspaceId: string,
  path: string,
  text: string,
  file: WorkflowFile,
  otherWorkflows: readonly CompiledWorkflowDefinition[],
  digestOf: (content: string) => string,
): RepositoryWorkflowBundle | SharedFileProblem => {
  const authoredWorkflowId = file.workflow.id;
  if (authoredWorkflowId === BUILTIN_WORKFLOW_ID)
    return problem(
      path,
      `${path} uses the built-in workflow ID "${authoredWorkflowId}".`,
      "Give the workflow another ID in the file.",
    );
  const workflowId = repositoryWorkflowId(workspaceId, authoredWorkflowId);
  let document: WorkflowDocument = {
    definition: { ...structuredClone(file.workflow), id: workflowId },
    prompts: structuredClone(file.prompts),
    layout: structuredClone(file.layout),
  };
  const roleInputs: (WorkflowFile["roles"][number] & { id: string })[] = [];
  const seenRoles = new Set<string>();
  for (const role of file.roles) {
    if (BUILTIN_ROLE_IDS.has(role.id))
      return problem(
        path,
        `${path} bundles a role with the built-in role ID "${role.id}".`,
        "Remove the role from the roles list to use the built-in role, or give it another ID.",
      );
    if (seenRoles.has(role.id))
      return problem(
        path,
        `${path} bundles role "${role.id}" twice.`,
        "Keep one copy of the role.",
      );
    seenRoles.add(role.id);
    const id = repositoryRoleId(workspaceId, authoredWorkflowId, role.id);
    document = renameWorkflowElement(document, "role", role.id, id);
    roleInputs.push({ ...structuredClone(role), id });
  }
  const roles: AgentRoleDefinition[] = [];
  for (const [index, input] of roleInputs.entries()) {
    const errors = checkWorkflowRole(input, {
      roles: [...BUILTIN_ROLES, ...roles],
      mode: "create",
      bindingVersions: [],
    }).filter(({ severity }) => severity === "error");
    if (errors.length > 0)
      return problem(
        path,
        `${path}: role "${file.roles[index]!.id}" is invalid. ${errors.map(({ message }) => message).join(" ")}`,
        "Correct the role in the file.",
      );
    roles.push(roleFromInput(input));
  }
  const errors = checkWorkflowDocument(document, {
    roles: [...BUILTIN_ROLES, ...roles],
    // The file is a copy of the host workflow with its authored ID, so the two can differ.
    otherWorkflows: otherWorkflows.filter(({ id }) => id !== authoredWorkflowId),
    takenWorkflowIds: new Set(),
  }).filter(({ severity }) => severity === "error");
  if (errors.length > 0)
    return problem(
      path,
      `${path} is not a publishable workflow: ${errors
        .slice(0, 3)
        .map(({ message, path: at }) =>
          at.length > 0 ? `${message} (at ${formatProblemPath(at)})` : message,
        )
        .join(" ")}`,
      "Open the workflow in the editor of the teammate who shared it, fix the problems, and save it to the repository again.",
    );
  return {
    path,
    authoredWorkflowId,
    workflowId,
    text,
    document,
    roles,
    digest: digestOf(JSON.stringify({ document, roles })),
  };
};

/**
 * Reads and checks the workflow files of a checkout. Each file gets a review entry. A file that
 * cannot be read, parsed, or published stays out of the bundles and names its problem. Several
 * files that claim one workflow ID are all invalid.
 */
export const readRepositoryWorkflowFiles = (input: {
  readonly checkout: CheckoutFiles;
  readonly revisionOf: RepositoryFilesPort["revisionOf"];
  readonly workspaceId: string;
  /** The latest version of each host workflow, for the checks of shared states. */
  readonly hostWorkflows: readonly CompiledWorkflowDefinition[];
}): Effect.Effect<RepositoryWorkflowFiles> =>
  Effect.gen(function* () {
    const listed = yield* input.checkout
      .listFiles(SHARED_WORKFLOWS_DIRECTORY, SHARED_WORKFLOW_FILE_SUFFIX)
      .pipe(Effect.result);
    if (listed._tag === "Failure") return unreadableWorkflowFiles(listed.failure);
    const read: ReadFile[] = [];
    for (const path of listed.success) {
      const result = yield* input.checkout.readFile(path).pipe(Effect.result);
      if (result._tag === "Failure") {
        read.push({ path, state: "unreadable", problem: problemOfFileError(result.failure) });
        continue;
      }
      if (result.success.state === "missing") continue;
      const { text, revision } = result.success;
      const parsed = parseWorkflowFile(text);
      if (!parsed.ok) {
        const where = parsed.line === null ? "" : ` (line ${parsed.line}, column ${parsed.column})`;
        read.push({
          path,
          text,
          revision,
          state: "invalid",
          problem: problem(path, `${path}: ${parsed.message}${where}`, "Correct the file."),
        });
        continue;
      }
      read.push({ path, text, revision, file: parsed.file });
    }

    const claims = new Map<string, string[]>();
    for (const entry of read)
      if ("file" in entry)
        claims.set(entry.file.workflow.id, [
          ...(claims.get(entry.file.workflow.id) ?? []),
          entry.path,
        ]);

    // A file must pass its own checks against the host workflows first. Only files that pass
    // take part in the checks between files, so a rejected file cannot reject a valid one.
    const standalone = new Map<ReadFile, RepositoryWorkflowBundle | SharedFileProblem>();
    for (const entry of read) {
      if (!("file" in entry)) continue;
      if (claims.get(entry.file.workflow.id)!.length > 1) continue;
      standalone.set(
        entry,
        bundleOf(
          input.workspaceId,
          entry.path,
          entry.text,
          entry.file,
          input.hostWorkflows,
          input.revisionOf,
        ),
      );
    }
    const peerDefinitions = new Map(
      [...standalone].flatMap(([entry, result]) =>
        "message" in result ? [] : [[entry, definitionOfDocument(result.document, 1)] as const],
      ),
    );
    const bundles: RepositoryWorkflowBundle[] = [];
    const reviews: SharedWorkflowFileReview[] = [];
    for (const entry of read) {
      if (!("file" in entry)) {
        reviews.push(entry);
        continue;
      }
      const paths = claims.get(entry.file.workflow.id)!;
      if (paths.length > 1) {
        reviews.push({
          state: "invalid",
          path: entry.path,
          text: entry.text,
          revision: entry.revision,
          problem: problem(
            entry.path,
            `Several files use workflow ID "${entry.file.workflow.id}": ${paths.join(", ")}.`,
            "Keep one file for each workflow ID.",
          ),
        });
        continue;
      }
      const own = standalone.get(entry)!;
      const peers = [...peerDefinitions].flatMap(([peer, definition]) =>
        peer === entry ? [] : [definition],
      );
      // Without a valid peer, the checks between files add nothing to the check of the file.
      const bundle =
        "message" in own || peers.length === 0
          ? own
          : bundleOf(
              input.workspaceId,
              entry.path,
              entry.text,
              entry.file,
              [...input.hostWorkflows, ...peers],
              input.revisionOf,
            );
      if ("message" in bundle) {
        reviews.push({
          state: "invalid",
          path: entry.path,
          text: entry.text,
          revision: entry.revision,
          problem: bundle,
        });
        continue;
      }
      bundles.push(bundle);
      reviews.push({
        state: "valid",
        path: entry.path,
        authoredWorkflowId: bundle.authoredWorkflowId,
        workflowId: bundle.workflowId,
        label: entry.file.workflow.label,
        text: entry.text,
        revision: entry.revision,
        roles: bundle.roles.map((role, index) => ({
          id: entry.file.roles[index]!.id,
          label: role.label,
          workspaceAccess: role.workspaceAccess,
          tools: [...role.tools],
        })),
      });
    }
    return { bundles, reviews };
  });
