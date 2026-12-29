import type {
  AgentRoleDefinition,
  CompiledWorkflowDefinition,
  WorkspaceRef,
  WorkflowCatalog,
  WorkflowDocument,
  WorkflowReference,
  WorkspaceWorkflowContext,
} from "@openducktor/contracts";
import type { CatalogWorkflow, TaskWorkflow } from "@openducktor/workflows";
import type { Effect } from "effect";
import type { TaskStoreError } from "./task-repository-ports";

/** The workflow assignment of a task. */
export type TaskWorkflowAssignment = {
  readonly workflowId: string;
  /** Null: the task follows the built-in workflow that ships with the app. */
  readonly workflowVersion: number | null;
};

/**
 * An assignment and the `published_at_ms` of its stored version, from the database read that gave
 * the assignment. Null: the built-in workflow, or a version that the database lacks.
 */
export type StampedTaskWorkflowAssignment = TaskWorkflowAssignment & {
  readonly workflowPublishedAtMs: number | null;
};

/** A task that the task store holds. Pass the task record when the code has read it. */
export type StoredTask = TaskWorkflowAssignment & { readonly id: string };

/**
 * Synchronous lookups in the host version cache. A miss is an error. A repository workflow version
 * has its origin and bundled roles.
 */
export type TaskWorkflowResolver = {
  /** The workflow version of an assignment, such as the assignment of a stored task. */
  readonly forTask: (assignment: TaskWorkflowAssignment) => CatalogWorkflow;
  /** The exact version. No latest-version substitution. */
  readonly forReference: (reference: WorkflowReference) => CatalogWorkflow;
};

/** A published custom version. */
export type WorkflowVersionKey = { readonly workflowId: string; readonly version: number };

/** A compiled custom version and the `updated_at_ms` of each custom role that it binds. */
export type CachedWorkflowVersion = {
  readonly workflow: CatalogWorkflow;
  /**
   * The `published_at_ms` of the stored version that the entry compiles. A deleted workflow can
   * come back with the same ID and version numbers, so the key alone does not identify a version.
   */
  readonly publishedAtMs: number;
  readonly roleStamps: ReadonlyMap<string, number>;
};

/**
 * The host version cache. A stored version never changes. An entry goes stale only when its
 * workflow is deleted and created again, or when a custom role that it binds changes. The SQLite
 * adapter checks and fills it in the database session that reads task rows, so each task record
 * that the store returns has its stored version in the cache.
 */
export type TaskWorkflowVersionCache = TaskWorkflowResolver & {
  /**
   * The custom versions of these assignments that the cache lacks or holds from another stored
   * version, without duplicates.
   */
  readonly missing: (assignments: Iterable<StampedTaskWorkflowAssignment>) => WorkflowVersionKey[];
  readonly cached: (key: WorkflowVersionKey) => CachedWorkflowVersion | undefined;
  readonly put: (key: WorkflowVersionKey, entry: CachedWorkflowVersion) => void;
  /**
   * Marks the cached versions that bind the role as stale. Call it after a role save or delete
   * commits. A lookup still serves a stale version, so records of earlier reads keep their
   * workflow; the next database read compiles the version again with the new role.
   */
  readonly dropRole: (roleId: string) => void;
  /** Drops the cached versions of the workflow. Call it after a workflow delete commits. */
  readonly dropWorkflow: (workflowId: string) => void;
  /** Keeps the assignment of each task that a database read returned, by workspace and task ID. */
  readonly noteTasks: (tasks: Iterable<StoredTask & { readonly workspaceId: string }>) => void;
  /** The workflow of the task that a database read of this host returned last, or undefined. */
  readonly forTaskId: (workspaceId: string, taskId: string) => TaskWorkflow | undefined;
};

/** A valid workflow file of a checkout, with host IDs for the workflow and its bundled roles. */
export type RepositoryWorkflowBundle = {
  readonly path: string;
  readonly authoredWorkflowId: string;
  readonly workflowId: string;
  readonly text: string;
  readonly document: WorkflowDocument;
  readonly roles: readonly AgentRoleDefinition[];
  /** Identifies the normalized content. Equal content gives an equal digest. */
  readonly digest: string;
};

/** The owners of workflow settings. */
export type WorkflowSettingsOwners = {
  /** The latest version of each workflow, the built-in workflow first. */
  readonly latest: readonly CatalogWorkflow[];
  /** The role catalog, with the roles that repository workflow versions bundle. */
  readonly roles: readonly AgentRoleDefinition[];
};

/** The workflow choices of a workspace. Reads availability, versions, and roles from the database. */
export type WorkspaceWorkflowPort = {
  /** The board and choices of a workspace, with the trusted workflow files of its checkout. */
  readonly context: (
    scope: WorkspaceRef,
  ) => Effect.Effect<WorkspaceWorkflowContext, TaskStoreError>;
  /** The given available workflow, or the default. Fails when the workflow is not available. */
  readonly newTaskWorkflow: (
    scope: WorkspaceRef,
    workflowId?: string,
    source?: import("@openducktor/contracts").RepositoryWorkflowSource,
  ) => Effect.Effect<TaskWorkflow, TaskStoreError>;
  /** The role catalog, the built-in workflow, the latest custom versions, and the versions in use. */
  readonly catalog: () => Effect.Effect<WorkflowCatalog, TaskStoreError>;
  /**
   * The owners of workflow settings: the latest version of each workflow, the built-in workflow
   * first, and the role catalog.
   */
  readonly settingsOwners: () => Effect.Effect<WorkflowSettingsOwners, TaskStoreError>;
  /**
   * Reads the task with its workflow, after the role copy of its version is current. Each session
   * start and attach calls it, so a role save reaches the sessions that start after it.
   */
  readonly sessionTaskWorkflow: (
    scope: WorkspaceRef & { taskId: string },
  ) => Effect.Effect<TaskWorkflow, TaskStoreError>;
};

/**
 * The workflow versions that the database stores. It reads no checkout: `withRepositoryWorkflows`
 * reads the workflow files, admits them, and gives their versions to `context`.
 */
export type WorkspaceWorkflowStore = Pick<
  WorkspaceWorkflowPort,
  "catalog" | "settingsOwners" | "sessionTaskWorkflow"
> & {
  /**
   * The board and choices of a workspace. `repositoryWorkflows` are the current admitted versions
   * of the trusted workflow files of the checkout; they follow the host workflows in the choices.
   */
  readonly context: (
    scope: WorkspaceRef,
    repositoryWorkflows: readonly CatalogWorkflow[],
  ) => Effect.Effect<WorkspaceWorkflowContext, TaskStoreError>;
  /** The given available host workflow, or the default. A repository workflow is not available. */
  readonly newTaskWorkflow: (
    scope: WorkspaceRef,
    workflowId?: string,
  ) => Effect.Effect<TaskWorkflow, TaskStoreError>;
  /**
   * Stores the current content of each workflow file as a version when its latest stored version
   * differs, in one write transaction, and returns the current versions in input order. When every
   * file is unchanged, it reads only and takes no write lock.
   */
  readonly admit: (
    scope: WorkspaceRef,
    bundles: readonly RepositoryWorkflowBundle[],
  ) => Effect.Effect<readonly CatalogWorkflow[], TaskStoreError>;
  /**
   * The definition of the latest version of each custom host workflow, without the built-in
   * workflow. A workflow file must match their shared states. One query.
   */
  readonly hostWorkflows: () => Effect.Effect<
    readonly CompiledWorkflowDefinition[],
    TaskStoreError
  >;
};
