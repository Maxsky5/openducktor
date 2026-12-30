import { resolveUniqueManagedWorktreeName } from "../../../application/workspaces/workspace-session-target-planning";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import path from "node:path";
import { createHash } from "node:crypto";
import { Effect } from "effect";
import type {
  AgentSessionAuthorizedRoot,
  RunnerWorkspaceRef,
  TransferOwner,
  TransferMapping,
} from "@openducktor/contracts";
import {
  type TransferScope,
  type TransferNative,
  type TransferItem,
} from "@openducktor/contracts/runner-link";
import type { NativeContent } from "@openducktor/core";

import { transferFiles } from "../../../adapters/attachments/transfer-files";
import type { WorktreeActionRunner } from "../../../application/actions/worktree-action-runner";

import type { WorktreeLocations } from "../../../application/runner-steps/worktrees/worktree-locations";
import type { TerminalService } from "../../../application/terminals/terminal-service";
import {
  type HostError,
  HostValidationError,
  toHostOperationError,
} from "../../../effect/host-errors";
import type { CleanupPlan } from "../../../ports/transfer-cleanup";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import type { WorktreeHooksPort } from "../../../ports/worktree-hooks-port";
import type { SessionFactJournalPort } from "../../../ports/server-request-port";

import type { MachineCheckoutReadPort } from "../../../ports/checkout-read-port";

import type { NodeRunnerLiveDeps } from "../../../interface/runner-link/runner/live-operation-handlers";
import type { NodeRunnerStorePorts } from "../../../interface/runner-link/runner/runner-store-operation-handlers";

export type Deps = {
  readSessionRootRefs(
    scope: RunnerWorkspaceRef,
  ): Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  store: NodeRunnerStorePorts;
  locations: WorktreeLocations;
  terminals: TerminalService;
  live: NodeRunnerLiveDeps;
  journal: SessionFactJournalPort;
  actions: WorktreeActionRunner;
  worktreeFiles: MachineWorktreeFilePort;
  hooks: WorktreeHooksPort;
  checkoutReads: MachineCheckoutReadPort;
  config: string;
  stage: () => string;
  filesystem: FilesystemPort;
};
type Reservation = {
  plan: CleanupPlan;
  tips: string[];
  profiles: TransferMapping[];
  items: TransferItem[];
  importing?: Promise<void>;
  preparedFingerprint?: string;
};
export const invalid = (message: string) => new HostValidationError({ message });
export const external = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) => toHostOperationError(cause, "runner.transfer"),
  });
export const context = (o: TransferOwner) =>
  o.kind === "task"
    ? { workspaceId: o.workspaceId, taskId: o.taskId }
    : { workspaceId: o.workspaceId, kind: o.kind, sessionId: o.sessionId };
export const ref = (dir: string, s: TransferNative) => ({
  workingDirectory: dir,
  externalSessionId: s.id,
});
export const localDigest = (content: NativeContent) =>
  createHash("sha256")
    .update(JSON.stringify([content.digest, content.model]))
    .digest("hex");
export const createResources = ({
  store,
  locations,
  terminals,
  live,
  config,
  stage,
  filesystem,
}: Deps) => {
  const reservations = new Map<string, Reservation>();

  const files = (s: TransferOwner) => transferFiles(config, stage, s.workspaceId);
  const checkout = (o: TransferOwner) =>
    Effect.gen(function* () {
      const found = yield* store.checkouts.read(o.workspaceId);
      if (!found) return yield* invalid("Link this workspace on the runner before moving.");
      return found.repoPath;
    });
  const destination = (o: TransferOwner) =>
    Effect.gen(function* () {
      if (o.kind === "task")
        return (yield* locations.requireTaskWorktree(o.workspaceId, o.taskId)).worktreePath;
      if (!/^[a-zA-Z0-9_-]+$/.test(o.sessionId)) return yield* invalid("Invalid chat folder name.");
      const root = yield* locations.workspaceSessionFolder(o.workspaceId);
      return path.join(
        root,
        yield* resolveUniqueManagedWorktreeName(filesystem, root, o.sessionId),
      );
    });
  const native = (o: TransferOwner, s: TransferNative) =>
    Effect.gen(function* () {
      const adapter = yield* live.adapterRegistry.resolveForScope({
        workspaceId: o.workspaceId,
        runnerId: terminals.runnerId,
        runtimeKind: s.kind,
        runtimeProfileId: s.profileId,
      });
      if (!adapter.sessionTransfer)
        return yield* invalid(`Session ${s.id} uses ${s.kind}, which cannot transfer sessions.`);
      return adapter.sessionTransfer;
    });
  const reservation = (s: TransferScope) =>
    Effect.gen(function* () {
      const current = reservations.get(s.moveId);
      if (!current || !(yield* store.transfers.read(s)))
        return yield* invalid("The transfer is no longer reserved.");
      return current;
    });
  const begin = (s: TransferScope, repoPath: string, worktreePath: string) =>
    Effect.gen(function* () {
      if (yield* store.transfers.read(s))
        return yield* invalid("Finish the previous cleanup first.");
      const plan: CleanupPlan = { repoPath, worktreePath, terminalIds: [], pending: [], git: null };
      yield* store.transfers.save(s, plan);
      const r: Reservation = { plan, tips: [], profiles: [], items: [] };
      reservations.set(s.moveId, r);
      return r;
    });
  return { files, checkout, destination, native, reservation, begin, store, reservations };
};
export type TransferResources = ReturnType<typeof createResources>;
