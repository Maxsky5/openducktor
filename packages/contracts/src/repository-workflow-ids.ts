/**
 * A workflow file of a checkout gets a host ID that no host workflow can take, so the host keys its
 * versions, tasks, and settings like any other workflow. The bundled roles of the file get host IDs
 * of the same form. Each authored part is URI-encoded, so an authored `:` cannot change the parts.
 */
const REPOSITORY_ID_PREFIX = "repository:";

/** True for an ID that only repository workflows and their bundled roles use. */
export const isRepositoryScopedId = (id: string): boolean => id.startsWith(REPOSITORY_ID_PREFIX);

/** True for a repository workflow or bundled role ID of the workspace. */
export const isRepositoryScopedIdOf = (id: string, workspaceId: string): boolean =>
  id.startsWith(`${REPOSITORY_ID_PREFIX}${workspaceId}:`);

export const repositoryWorkflowId = (workspaceId: string, authoredWorkflowId: string): string =>
  `${REPOSITORY_ID_PREFIX}${workspaceId}:${encodeURIComponent(authoredWorkflowId)}`;

export const repositoryRoleId = (
  workspaceId: string,
  authoredWorkflowId: string,
  authoredRoleId: string,
): string =>
  `${repositoryWorkflowId(workspaceId, authoredWorkflowId)}:${encodeURIComponent(authoredRoleId)}`;

export type RepositoryWorkflowIdParts = {
  readonly workspaceId: string;
  readonly authoredWorkflowId: string;
};

export type RepositoryRoleIdParts = RepositoryWorkflowIdParts & {
  readonly authoredRoleId: string;
};

/** The workspace ID and the decoded authored parts of a repository ID, or null. */
const decodedParts = (
  id: string,
): { readonly workspaceId: string; readonly authored: readonly string[] } | null => {
  if (!isRepositoryScopedId(id)) return null;
  const [workspaceId = "", ...encoded] = id.slice(REPOSITORY_ID_PREFIX.length).split(":");
  try {
    return { workspaceId, authored: encoded.map((part) => decodeURIComponent(part)) };
  } catch {
    return null;
  }
};

/** The workspace and authored ID of a repository workflow ID, or null for another ID. */
export const parseRepositoryWorkflowId = (id: string): RepositoryWorkflowIdParts | null => {
  const parts = decodedParts(id);
  const [authoredWorkflowId, ...rest] = parts?.authored ?? [];
  if (!parts || authoredWorkflowId === undefined || rest.length > 0) return null;
  return repositoryWorkflowId(parts.workspaceId, authoredWorkflowId) === id
    ? { workspaceId: parts.workspaceId, authoredWorkflowId }
    : null;
};

/** The workspace and authored IDs of a repository role ID, or null for another ID. */
export const parseRepositoryRoleId = (id: string): RepositoryRoleIdParts | null => {
  const parts = decodedParts(id);
  const [authoredWorkflowId, authoredRoleId, ...rest] = parts?.authored ?? [];
  if (!parts || authoredWorkflowId === undefined || authoredRoleId === undefined || rest.length > 0)
    return null;
  return repositoryRoleId(parts.workspaceId, authoredWorkflowId, authoredRoleId) === id
    ? { workspaceId: parts.workspaceId, authoredWorkflowId, authoredRoleId }
    : null;
};
