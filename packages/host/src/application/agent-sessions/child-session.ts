import { SIDE_CHAT_TITLE, checkoutForRunner, isNoProjectWorkspace } from "@openducktor/contracts";
import type {
  AgentChatRef,
  AgentSessionControlSummary,
  AgentSessionModelSelection,
  AgentSessionRecord,
  HandoffNativeSession,
  RunnerWorkspaceRef,
  SessionMcpServerOverrides,
  WorkspaceSession,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostValidationError } from "../../effect/host-errors";
import {
  type RuntimeOwnershipScopeDependencies,
  resolveRuntimeOwnershipScopeInCatalog,
} from "../workspaces/workspace-session-import-owners";

export const resolveChildOwnershipScope = (
  deps: RuntimeOwnershipScopeDependencies,
  { workspaceId, runnerId }: RunnerWorkspaceRef,
  stale: () => HostValidationError,
) =>
  Effect.gen(function* () {
    const catalog = yield* deps.settings.getWorkspaceCatalog();
    const checkout = checkoutForRunner(
      catalog.openWorkspaces.find((item) => item.workspaceId === workspaceId),
      runnerId,
    );
    if (!checkout && !isNoProjectWorkspace(workspaceId)) return yield* stale();
    return yield* resolveRuntimeOwnershipScopeInCatalog(deps.checkoutReads, catalog, {
      workspaceId,
      runnerId,
      repoPath: checkout?.repoPath ?? null,
    });
  });

export const isIdleChildSession = (
  started: AgentSessionControlSummary,
  expected: Pick<AgentSessionControlSummary, "runnerId" | "runtimeKind" | "workingDirectory">,
) =>
  started.status === "idle" &&
  started.runnerId === expected.runnerId &&
  started.runtimeKind === expected.runtimeKind &&
  started.workingDirectory === expected.workingDirectory;

type ChildSessionInput = {
  id: string;
  parent: AgentChatRef;
  record: WorkspaceSession | AgentSessionRecord;
  member: HandoffNativeSession;
  model: AgentSessionModelSelection;
  startedAt: string;
  now: number;
} & ({ subagentTitle: string } | { mcpServerOverrides: SessionMcpServerOverrides | undefined });

export function childSessionOwner(input: ChildSessionInput) {
  const { id, parent, record, member, model, startedAt, now } = input;
  const delegated = "subagentTitle" in input;
  const child: AgentChatRef =
    parent.kind === "workspace_session"
      ? { ...parent, sessionId: id }
      : { ...parent, first: member };
  const settings = {
    runnerId: record.runnerId,
    selectedModel: model,
    ...(!delegated && { mcpServerOverrides: input.mcpServerOverrides }),
  };
  const session: WorkspaceSession | AgentSessionRecord =
    "executionTarget" in record
      ? {
          ...settings,
          id,
          externalSessionId: member.externalSessionId,
          runtimeKind: member.runtimeKind,
          runtimeProfileId: member.runtimeProfileId,
          roleSnapshot: delegated ? null : record.roleSnapshot,
          executionTarget: record.executionTarget,
          targetBranch: record.targetBranch,
          manualTitle: delegated ? input.subagentTitle : null,
          generatedTitle: delegated ? null : SIDE_CHAT_TITLE,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
        }
      : { ...settings, ...member, role: record.role, startedAt };
  return { id, parent, child, session };
}
