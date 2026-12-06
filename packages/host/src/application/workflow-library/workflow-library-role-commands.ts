import {
  isRepositoryScopedId,
  type WorkflowRoleInput,
  type WorkflowRoleSaveResult,
} from "@openducktor/contracts";
import { checkWorkflowRole, roleFromInput, roleInputOf, withFields } from "@openducktor/workflows";
import { Clock, Effect } from "effect";
import type { WorkflowLibraryTransaction } from "../../ports/workflow-library-store-port";
import { roleCatalogOf } from "../tasks/task-workflows";
import {
  builtinRoleIds,
  errorCount,
  type Inputs,
  invalid,
  joinNames,
  requireVersion,
  type Result,
  type WorkflowLibraryServiceDeps,
} from "./workflow-library-support";

type ClearableRoleField = "icon" | "defaultPanel";

/**
 * The fields of a custom role to change. A missing or undefined field keeps its value. Null clears
 * an optional field.
 */
export type WorkflowRolePatch = {
  readonly [Field in keyof WorkflowRoleInput]?:
    | WorkflowRoleInput[Field]
    | (Field extends ClearableRoleField ? null : never)
    | undefined;
};

/** The custom role mutations. Each commit sends the library event. */
export const createWorkflowRoleCommands = ({
  store,
  publishLibraryChanged,
}: WorkflowLibraryServiceDeps) => {
  /**
   * Saves a role input in a write transaction, or returns its problems. On update, each published
   * version that binds the role must still compile.
   */
  const checkAndSaveRole = (
    transaction: WorkflowLibraryTransaction,
    input: WorkflowRoleInput,
    mode: "create" | "update",
    nowMs: number,
  ) =>
    Effect.gen(function* () {
      const customRoles = yield* transaction.roles();
      const previous = customRoles.find(({ role }) => role.id === input.id)?.role;
      const bindings = mode === "update" ? yield* transaction.roleBindings(input.id) : [];
      const bindingVersions = yield* Effect.forEach(
        bindings.flatMap(({ workflowId, versions: bound }) =>
          bound.map((version) => ({ workflowId, version })),
        ),
        ({ workflowId, version }) =>
          requireVersion(transaction, workflowId, version).pipe(
            Effect.map(({ document }) => document),
          ),
      );
      const problems = checkWorkflowRole(input, {
        roles: roleCatalogOf(customRoles.map(({ role }) => role)),
        mode,
        bindingVersions,
      });
      if (errorCount(problems) > 0) return { outcome: "problems" as const, problems };
      const role = roleFromInput(input, previous);
      yield* transaction.saveRole({ role, nowMs });
      return { outcome: "saved" as const, role };
    });

  const publishSaved = (result: WorkflowRoleSaveResult) =>
    Effect.sync(() => {
      if (result.outcome === "saved") publishLibraryChanged({ scope: "commit" });
      return result;
    });

  /**
   * Saves a custom role, or returns its problems. Each published version that binds the role must
   * still compile. Built-in roles are read-only.
   */
  const saveRole = (input: Inputs["workflow_role_save"]): Result<WorkflowRoleSaveResult> =>
    Effect.gen(function* () {
      if (builtinRoleIds.has(input.role.id) && input.mode === "update")
        return yield* invalid(
          `Built-in role "${input.role.id}" is read-only. Duplicate it to make a custom role.`,
          "role.id",
        );
      if (isRepositoryScopedId(input.role.id))
        return yield* invalid(
          `Role ID "${input.role.id}" starts with "repository:", which only repository workflows use. Pick another ID.`,
          "role.id",
        );
      const nowMs = yield* Clock.currentTimeMillis;
      const result = yield* store.transact("workflow-library.role-save", (transaction) =>
        checkAndSaveRole(transaction, input.role, input.mode, nowMs),
      );
      return yield* publishSaved(result);
    });

  /**
   * Changes some fields of a custom role in one transaction, or returns its problems. The role
   * keeps its ID. Built-in roles are read-only.
   */
  const updateRolePatch = (input: {
    readonly roleId: string;
    readonly patch: WorkflowRolePatch;
  }): Result<WorkflowRoleSaveResult> =>
    Effect.gen(function* () {
      const { roleId, patch } = input;
      if (builtinRoleIds.has(roleId))
        return yield* invalid(
          `Built-in role "${roleId}" is read-only. Create a custom role instead.`,
          "roleId",
        );
      if (patch.id !== undefined && patch.id !== roleId)
        return yield* invalid(
          `The ID of role "${roleId}" cannot change. Create a new role with ID "${patch.id}" instead.`,
          "id",
        );
      const nowMs = yield* Clock.currentTimeMillis;
      const result = yield* store.transact("workflow-library.role-update", (transaction) =>
        Effect.gen(function* () {
          const stored = (yield* transaction.roles()).find(({ role }) => role.id === roleId);
          if (!stored)
            return yield* invalid(
              `Role "${roleId}" does not exist on this host. Reload the role list.`,
              "roleId",
            );
          const role = withFields(roleInputOf(stored.role), patch);
          return yield* checkAndSaveRole(transaction, role, "update", nowMs);
        }),
      );
      return yield* publishSaved(result);
    });

  /** Deletes a custom role and its settings. It fails while a version or a draft binds it. */
  const deleteRole = (input: Inputs["workflow_role_delete"]): Result<void> =>
    Effect.gen(function* () {
      if (builtinRoleIds.has(input.roleId))
        return yield* invalid(`Built-in role "${input.roleId}" cannot be deleted.`, "roleId");
      yield* store.transact("workflow-library.role-delete", (transaction) =>
        Effect.gen(function* () {
          const customRoles = yield* transaction.roles();
          if (!customRoles.some(({ role }) => role.id === input.roleId))
            return yield* invalid(
              `Role "${input.roleId}" does not exist on this host. Reload the role list.`,
              "roleId",
            );
          const [bindings, workflows] = yield* Effect.all([
            transaction.roleBindings(input.roleId),
            transaction.workflows(),
          ]);
          if (bindings.length > 0) {
            const deleted = new Set(
              workflows.filter((row) => row.deletedAtMs !== null).map((row) => row.workflowId),
            );
            const names = bindings.map(({ workflowId, versions: bound, draft }) => {
              const parts = [
                ...(deleted.has(workflowId) ? ["deleted"] : []),
                ...(bound.length > 0
                  ? [`${bound.length === 1 ? "version" : "versions"} ${bound.join(", ")}`]
                  : []),
                ...(draft ? ["draft"] : []),
              ];
              return `"${workflowId}" (${parts.join(", ")})`;
            });
            const keptVersions = bindings.some(({ workflowId }) => deleted.has(workflowId))
              ? " A deleted workflow keeps the versions that its closed tasks use, so delete those tasks first."
              : "";
            return yield* invalid(
              `Role "${input.roleId}" cannot be deleted while workflows bind it: ${joinNames(names)}. Remove the role from those drafts, or delete those workflows first.${keptVersions}`,
              "roleId",
            );
          }
          yield* transaction.deleteRole(input.roleId);
        }),
      );
      publishLibraryChanged({ scope: "commit" });
    });

  return { saveRole, updateRolePatch, deleteRole };
};
