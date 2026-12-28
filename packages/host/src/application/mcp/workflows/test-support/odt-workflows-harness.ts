import { TEST_RUNNER_ID } from "../../../../test-support/runner-id";
import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  type OdtCaller,
  type OdtWorkflowDesignerToolInputs,
  type OdtWorkflowDesignerToolName,
  type RuntimeKind,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { type JSONType, z } from "zod";
import { HostValidationError } from "../../../../effect/host-errors";
import type { WorkspaceRuntimeSessionOwner } from "../../../../ports/workspace-session-store-port";
import { repoConfigFixture } from "../../../../test-support/repo-config-fixture";
import { workspaceRecordFixture } from "../../../../test-support/workspace-record-fixture";
import { createCallerChainResolver } from "../../../agent-sessions/caller-chain-resolver";
import { createSavedOwnerResolver } from "../../../agent-sessions/saved-owner-resolver";
import { createWorkflowLibraryHarness } from "../../../workflow-library/test-support/workflow-library-harness";
import { createWorkflowDesignerApprovalLedger } from "../designer-approval-ledger";
import { createOdtWorkflowsBridgeService } from "../odt-workflows-bridge-service";
import { createWorkflowsMcpReadiness } from "../workflows-mcp-readiness";

/** A tool input that a test sends, valid or not. */
type ToolInput =
  | OdtWorkflowDesignerToolInputs[OdtWorkflowDesignerToolName]
  | Record<string, JSONType>;

/** The runtime session of the Workflow designer Workspace Session of the harness. */
export const DESIGNER_CALLER = {
  runtime: "codex",
  runtimeSessionId: "designer-thread",
} as const satisfies OdtCaller;

/** A saved root session of the harness workspace. */
export const workspaceSessionOwner = (
  workspaceId: string,
  externalSessionId: string,
  fields: {
    roleSnapshotId?: string | null;
    archived?: boolean;
    workspaceId?: string;
    runtimeKind?: RuntimeKind;
  } = {},
): WorkspaceRuntimeSessionOwner => ({
  workspaceId: fields.workspaceId ?? workspaceId,
  kind: "workspace",
  sessionId: `chat-${externalSessionId}`,
  archived: fields.archived ?? false,
  roleSnapshotId:
    fields.roleSnapshotId === undefined ? BUILTIN_WORKFLOW_DESIGNER_ROLE_ID : fields.roleSnapshotId,
  runtimeKind: fields.runtimeKind ?? "codex",
  runtimeProfileId: fields.runtimeKind ?? "codex",
  externalSessionId,
});

/**
 * A real workflow library on a migrated SQLite database, a real caller resolver over a list of
 * saved root sessions, and the workflows bridge service over both.
 */
export const createWorkflowsBridgeHarness = async () => {
  const {
    database,
    service: workflowLibrary,
    libraryEvents,
    insertTask,
  } = await createWorkflowLibraryHarness();
  const { workspaceId } = database;
  const owners: WorkspaceRuntimeSessionOwner[] = [
    workspaceSessionOwner(workspaceId, DESIGNER_CALLER.runtimeSessionId),
  ];
  const workspace = workspaceRecordFixture({
    workspaceId,
    workspaceName: "Fair Nest",
    checkouts: [
      {
        runnerId: TEST_RUNNER_ID,
        checkout: {
          repoPath: database.repoPath,
          hasConfig: true,
          configuredWorktreeBasePath: null,
          defaultWorktreeBasePath: null,
          effectiveWorktreeBasePath: null,
        },
      },
    ],
  });
  const designerApprovals = createWorkflowDesignerApprovalLedger();
  const service = createOdtWorkflowsBridgeService({
    workflowLibrary,
    designerApprovals,
    workflowsReadiness: createWorkflowsMcpReadiness(),
    workspaceSettingsService: { listWorkspaces: () => Effect.succeed([workspace]) },
    // The runner part reads the caller chain; the server part finds its saved owner.
    callerChains: createCallerChainResolver({
      runnerId: TEST_RUNNER_ID,
      liveSessions: { list: () => [] },
    }),
    savedOwners: createSavedOwnerResolver({
      runnerId: TEST_RUNNER_ID,
      workspaceSettings: {
        getLocalRepoConfig: (requested) =>
          requested === workspaceId
            ? Effect.succeed(
                repoConfigFixture({
                  workspaceId,
                  checkouts: [
                    { runnerId: TEST_RUNNER_ID, checkout: { repoPath: database.repoPath } },
                  ],
                }),
              )
            : Effect.fail(
                new HostValidationError({
                  field: "workspaceId",
                  message: `Workspace '${requested}' is not configured.`,
                }),
              ),
      },
      workspaceSessions: {
        listRuntimeOwners: (scope) =>
          Effect.succeed(
            owners.filter(
              (owner) =>
                owner.workspaceId === scope.workspaceId &&
                (scope.filter === undefined ||
                  (owner.runtimeKind === scope.filter.runtimeKind &&
                    scope.filter.externalSessionIds.includes(owner.externalSessionId))),
            ),
          ),
      },
    }),
  });
  /** The tool input plus the workspace and the caller, as the MCP server sends it. */
  const body = (input: ToolInput, caller: OdtCaller): JSONType =>
    z.json().parse({ ...input, workspaceId, caller });
  /** Runs a tool as the Workflow designer session and returns its result. */
  const call = <Name extends OdtWorkflowDesignerToolName>(
    toolName: Name,
    input: OdtWorkflowDesignerToolInputs[Name],
  ) => Effect.runPromise(service.invoke(toolName, body(input, DESIGNER_CALLER)));
  /** Runs a tool that must fail and returns its failure. */
  const fail = (
    toolName: OdtWorkflowDesignerToolName,
    input: ToolInput,
    caller: OdtCaller = DESIGNER_CALLER,
  ) => Effect.runPromise(Effect.flip(service.invoke(toolName, body(input, caller))));
  return {
    workspaceId,
    owners,
    designerApprovals,
    service,
    workflowLibrary,
    libraryEvents,
    call,
    fail,
    insertTask,
    run: <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect),
    cleanup: database.cleanup,
  };
};
