import {
  localCheckoutValuesSchema,
  machineValuesSchema,
  type MachineEdits,
  type MachineValues,
} from "@openducktor/contracts";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import type { CheckoutInventory } from "../../../ports/workspace-checkouts-port";
import {
  checkouts,
  runnerWorkspaceOverrides,
  type RunnerStoreSession,
} from "./sqlite-runner-store-schema";

const parse = (json: string | null) => (json === null ? undefined : JSON.parse(json));

const decode = (row: typeof runnerWorkspaceOverrides.$inferSelect) => {
  const overrides = machineValuesSchema.parse({
    actions: parse(row.actionsJson),
    environment: parse(row.environmentJson),
    beforeWorktreeRemoval: parse(row.beforeRemovalJson),
    worktreeCopyPaths: parse(row.copyPathsJson),
  });
  const local = localCheckoutValuesSchema.parse({
    actions: parse(row.localActionsJson),
    defaultActionId: row.localDefaultActionId ?? undefined,
    beforeWorktreeRemoval: parse(row.localBeforeRemovalJson),
    worktreeCopyPaths: parse(row.localCopyPathsJson),
  });
  return {
    ...(Object.values(overrides).some((value) => value !== undefined) && { overrides }),
    ...(Object.values(local).some((value) => value !== undefined) && { local }),
  };
};

export const checkoutInventory = (session: RunnerStoreSession, workspaceId?: string) =>
  Effect.gen(function* () {
    const operation = "runnerSettings.checkoutInventory";
    const rows = yield* session.execute(
      (db) =>
        db
          .select({
            workspaceId: checkouts.workspaceId,
            repoPath: checkouts.repoPath,
            worktreeBasePath: checkouts.worktreeBasePath,
            trustDeclined: checkouts.trustDeclined,
            values: runnerWorkspaceOverrides,
          })
          .from(checkouts)
          .leftJoin(
            runnerWorkspaceOverrides,
            eq(runnerWorkspaceOverrides.workspaceId, checkouts.workspaceId),
          )
          .where(workspaceId === undefined ? undefined : eq(checkouts.workspaceId, workspaceId)),
      operation,
    );
    return yield* Effect.try({
      try: () =>
        rows.map(({ values, trustDeclined, ...checkout }): CheckoutInventory => ({
          ...checkout,
          ...(trustDeclined && { trustDeclined }),
          ...(values && decode(values)),
        })),
      catch: (cause) =>
        new HostOperationError({
          operation,
          message: "Cannot read the checkout settings. Check the runner database.",
          cause,
        }),
    });
  });

const applyEdits = (current: MachineValues, edits: MachineEdits) => {
  const actions = new Map(current.actions?.map((action) => [action.id, action]));
  for (const edit of edits.actions ?? []) {
    if (edit.type === "clear") actions.delete(edit.id);
    else actions.set(edit.id, edit.value);
  }
  const environment = new Map(Object.entries(current.environment ?? {}));
  for (const [name, edit] of Object.entries(edits.environment ?? {})) {
    if (edit.type === "clear") environment.delete(name);
    else environment.set(name, edit.value);
  }
  const list = (name: "beforeWorktreeRemoval" | "worktreeCopyPaths") => {
    const edit = edits[name];
    const value = edit ? (edit.type === "set" ? edit.value : undefined) : current[name];
    return value ? JSON.stringify(value) : null;
  };
  return {
    actionsJson: actions.size ? JSON.stringify([...actions.values()]) : null,
    environmentJson: environment.size ? JSON.stringify(Object.fromEntries(environment)) : null,
    beforeRemovalJson: list("beforeWorktreeRemoval"),
    copyPathsJson: list("worktreeCopyPaths"),
  };
};

export const saveCheckoutOverrides = (
  session: RunnerStoreSession,
  current: CheckoutInventory,
  edits: MachineEdits,
) => {
  const { workspaceId } = current;
  const values = applyEdits(current.overrides ?? {}, edits);
  if (!current.local && Object.values(values).every((value) => value === null))
    return session.execute(
      (db) =>
        db
          .delete(runnerWorkspaceOverrides)
          .where(eq(runnerWorkspaceOverrides.workspaceId, workspaceId)),
      "runnerSettings.clearOverrides",
    );
  return session.execute(
    (db) =>
      db
        .insert(runnerWorkspaceOverrides)
        .values({ workspaceId, ...values })
        .onConflictDoUpdate({ target: runnerWorkspaceOverrides.workspaceId, set: values }),
    "runnerSettings.saveOverrides",
  );
};
