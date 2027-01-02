import type { z } from "zod";
import type { TransferFilesPort, TransferGitPort } from "../../../ports/transfer-worktree-port";
import type { RunnerWorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";
import type { RunnerTaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { AgentSessionLiveAdapterRegistryPort } from "../../../ports/agent-session-live-adapter-port";
import type { RuntimeRegistryPort } from "../../../ports/runtime-registry-port";
import type { AgentSessionLiveStateService } from "../../agent-sessions/agent-session-live-state-service";
import type { UsageLimitAutoResumeService } from "../../agent-sessions/usage-limit-auto-resume-service";
import { resolveUniqueManagedWorktreeName } from "../../workspaces/workspace-session-target-planning";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import { Effect } from "effect";
import type {
  AgentSessionAuthorizedRoot,
  RunnerWorkspaceRef,
  TransferOwner,
  TransferMapping,
} from "@openducktor/contracts";
import type {
  TRANSFER_OPERATIONS,
  TransferScope,
  TransferNative,
  TransferItem,
} from "@openducktor/contracts/runner-link";
import type { NativeContent } from "@openducktor/core";
import type { WorktreeActionRunner } from "../../actions/worktree-action-runner";
import type { WorktreeLocations } from "../worktrees/worktree-locations";
import type { TerminalService } from "../../terminals/terminal-service";
import {
  type HostError,
  HostValidationError,
  toHostOperationError,
} from "../../../effect/host-errors";
import {
  isFolderPlan,
  type CleanupPlan,
  type FolderCleanupPlan,
  type GitCleanupPlan,
  type TransferCleanupStore,
} from "../../../ports/transfer-cleanup";
import type { MachineSessionFoldersPort } from "../../../ports/session-folders-port";
import type { TransferFolderPort } from "../../../ports/transfer-folder-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import type { WorktreeHooksPort } from "../../../ports/worktree-hooks-port";
import type { SessionFactJournalPort } from "../../../ports/server-request-port";
import type { MachineCheckoutReadPort } from "../../../ports/checkout-read-port";

export type RunnerTransferDependencies = {
  readSessionRootRefs(
    scope: RunnerWorkspaceRef,
  ): Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  store: {
    checkouts: Pick<RunnerWorkspaceCheckoutsPort, "read">;
    transfers: TransferCleanupStore;
    taskBranchClaims: Pick<RunnerTaskBranchClaimsPort, "readTask" | "list" | "release" | "claim">;
  };
  locations: WorktreeLocations;
  terminals: TerminalService;
  live: {
    adapterRegistry: Pick<AgentSessionLiveAdapterRegistryPort, "resolveForScope">;
    runtimeRegistry: Pick<RuntimeRegistryPort, "status">;
    live: Pick<AgentSessionLiveStateService, "read" | "releaseSession">;
    autoResume: Pick<UsageLimitAutoResumeService, "hasScheduled">;
  };
  journal: SessionFactJournalPort;
  actions: WorktreeActionRunner;
  worktreeFiles: MachineWorktreeFilePort;
  hooks: WorktreeHooksPort;
  checkoutReads: MachineCheckoutReadPort;
  git: TransferGitPort;
  folder: Pick<TransferFolderPort, "fingerprint">;
  sessionFolders: MachineSessionFoldersPort;
  files(owner: TransferOwner): TransferFilesPort;
  digest(data: string | Uint8Array): string;
  filesystem: FilesystemPort;
};
type Reservation<Plan extends CleanupPlan = CleanupPlan> = {
  plan: Plan;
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
export const createResources = ({
  store,
  locations,
  terminals,
  live,
  files,
  digest,
  filesystem,
}: RunnerTransferDependencies) => {
  const reservations = new Map<string, Reservation>();

  const localDigest = (content: NativeContent) =>
    digest(JSON.stringify([content.digest, content.model]));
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
      return filesystem.join(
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
  const gitReservation = (s: TransferScope) =>
    reservation(s).pipe(
      Effect.flatMap((current) => {
        const { plan } = current;
        return isFolderPlan(plan)
          ? Effect.fail(invalid("This move copies a session folder. Review the move again."))
          : // The same object, because each step changes the reservation in place.
            Effect.succeed({ r: current, plan });
      }),
    );
  const folderReservation = (s: TransferScope) =>
    reservation(s).pipe(
      Effect.flatMap((current) => {
        const { plan } = current;
        return isFolderPlan(plan)
          ? Effect.succeed({ r: current, plan })
          : Effect.fail(invalid("This move copies a worktree. Review the move again."));
      }),
    );
  const beginPlan = <Plan extends CleanupPlan>(s: TransferScope, plan: Plan) =>
    Effect.gen(function* () {
      if (yield* store.transfers.read(s))
        return yield* invalid("Finish the previous cleanup first.");
      yield* store.transfers.save(s, plan);
      const r: Reservation<Plan> = { plan, tips: [], profiles: [], items: [] };
      reservations.set(s.moveId, r);
      return r;
    });
  const begin = (s: TransferScope, repoPath: string, worktreePath: string) =>
    beginPlan<GitCleanupPlan>(s, {
      repoPath,
      worktreePath,
      terminalIds: [],
      pending: [],
      git: null,
    });
  const beginFolder = (s: TransferScope, folderPath: string) =>
    beginPlan<FolderCleanupPlan>(s, {
      kind: "folder",
      folderPath,
      fingerprint: null,
      terminalIds: [],
      pending: [],
    });
  return {
    localDigest,
    files,
    checkout,
    destination,
    native,
    reservation,
    gitReservation,
    folderReservation,
    begin,
    beginFolder,
    store,
    reservations,
  };
};
export type TransferResources = ReturnType<typeof createResources>;

export type TransferInput<K extends keyof typeof TRANSFER_OPERATIONS> = z.output<
  (typeof TRANSFER_OPERATIONS)[K]["input"]
>;
