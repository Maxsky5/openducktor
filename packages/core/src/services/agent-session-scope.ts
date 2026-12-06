import type {
  AgentSessionRepositoryScope,
  AgentSessionScope,
  RuntimeSessionAssociation,
  RuntimeSessionRepositoryScope,
  RuntimeSessionScope,
} from "@openducktor/contracts";

export type AgentSessionAssociationTransition =
  | { kind: "accepted"; association: RuntimeSessionAssociation }
  | { kind: "conflict"; previous: RuntimeSessionScope; incoming: RuntimeSessionScope };

/** The scope that a live snapshot shows a client. The built-in role stays in the host. */
export const toClientRepositoryScope = (
  scope: RuntimeSessionRepositoryScope,
): AgentSessionRepositoryScope => {
  const { builtinRole: _, ...clientScope } = scope;
  return clientScope;
};

export const agentSessionScopesEqual = (
  left: AgentSessionScope,
  right: AgentSessionScope,
): boolean => {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "repository") {
    return right.kind === "repository" && left.workspaceId === right.workspaceId;
  }
  return (
    right.kind === "workflow" &&
    left.workspaceId === right.workspaceId &&
    left.taskId === right.taskId &&
    left.role === right.role
  );
};

export const describeAgentSessionScope = (scope: AgentSessionScope): string => {
  if (scope.kind === "repository") {
    return `repository scope for workspace '${scope.workspaceId}'`;
  }
  return `workflow scope for task '${scope.taskId}' and role '${scope.role}'`;
};

export const resolveAgentSessionAssociationTransition = (
  previous: RuntimeSessionAssociation | undefined,
  incoming: RuntimeSessionAssociation,
): AgentSessionAssociationTransition => {
  if (!previous || previous.kind === "unbound") {
    return { kind: "accepted", association: incoming };
  }
  if (incoming.kind === "unbound") {
    return { kind: "accepted", association: previous };
  }
  if (agentSessionScopesEqual(previous, incoming)) {
    return { kind: "accepted", association: incoming };
  }
  return { kind: "conflict", previous, incoming };
};
