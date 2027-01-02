import type { TransferInspection, TransferScope } from "@openducktor/contracts/runner-link";
import { Effect, Result } from "effect";
import type { HostError } from "../../../effect/host-errors";
import { readDataFolderInRepository } from "../../../ports/session-folders-port";
import type { FolderCleanupPlan } from "../../../ports/transfer-cleanup";
import {
  invalid,
  type RunnerTransferDependencies,
  type TransferInput,
  type TransferResources,
} from "./runner-transfer-resources";
import type { TransferSessions } from "./runner-transfer-sessions";

type FolderInspection = { directory: string; refusal?: HostError };

/** The steps that move a session folder. They need no checkout and run no Git. */
export const createFolderTransfer = (
  { checkoutReads, filesystem, folder, sessionFolders, store }: RunnerTransferDependencies,
  { beginFolder, folderReservation }: Pick<TransferResources, "beginFolder" | "folderReservation">,
  { requireIdle, inspectSessions, captureSessions }: TransferSessions,
) => {
  const inspectFolder = (
    input: TransferInput<"transfer.inspect">,
    { directory, refusal }: FolderInspection,
  ) =>
    Effect.gen(function* () {
      const inspection: TransferInspection = {
        directory,
        attached: false,
        branchNames: [],
        branch: null,
        tips: [],
        upstream: null,
        managed: true,
        terminals: [],
        sessions: [],
        versions: [],
        active: [],
        issues: refusal ? [{ message: refusal.message }] : [],
      };
      yield* inspectSessions(input, directory, inspection);
      return inspection;
    });
  /** The new folder of the target, or the refusal of its data folder. */
  const inspectTargetFolder = (folderName: string, prepared: boolean) =>
    Effect.gen(function* () {
      const directory = filesystem.join(yield* sessionFolders.root(), folderName);
      if (prepared) return { directory };
      const planned = yield* Effect.result(sessionFolders.plan({ folderName }));
      if (Result.isFailure(planned)) {
        if (readDataFolderInRepository(planned.failure) === null)
          return yield* Effect.fail(planned.failure);
        return { directory, refusal: planned.failure };
      }
      if (yield* filesystem.exists(planned.success))
        return yield* invalid(
          `The destination folder already exists: ${planned.success}. Move it away, then review the move again.`,
        );
      return { directory: planned.success };
    });
  const ready = (s: TransferScope) =>
    Effect.gen(function* () {
      const { plan } = yield* folderReservation(s);
      if (s.side === "target") return;
      if ((yield* folder.fingerprint(plan.folderPath)) !== plan.fingerprint)
        return yield* invalid(
          "The files of the session folder changed during the move. Review the move again.",
        );
    });
  return {
    /** The inspection of a folder move, or null when the input names no session folder. */
    inspect: (input: TransferInput<"transfer.inspect">) =>
      Effect.gen(function* () {
        if (input.side === "source" && input.sourceTarget?.kind === "session_folder")
          return yield* inspectFolder(input, {
            directory: yield* checkoutReads.validateSessionTarget(null, input.sourceTarget),
          });
        if (input.side === "target" && input.folderName !== undefined)
          return yield* inspectFolder(
            input,
            yield* inspectTargetFolder(input.folderName, input.prepared === true),
          );
        return null;
      }),
    ready,
    capture: (s: TransferInput<"transfer.captureFolder">) =>
      Effect.gen(function* () {
        if (s.side !== "source") return yield* invalid("Only a source can capture.");
        const dir = yield* checkoutReads.validateSessionTarget(null, s.sourceTarget);
        for (const session of s.sessions) yield* requireIdle(s.workspaceId, dir, session);
        const r = yield* beginFolder(s, dir);
        const fingerprint = yield* folder.fingerprint(dir);
        r.plan.fingerprint = fingerprint;
        // A folder that the review keeps is not in the plan, so no later cleanup removes it.
        if (!s.keepsFolder) r.plan.pending.push({ state: "owned", item: { kind: "folder" } });
        yield* captureSessions(s, dir, r);
        yield* store.transfers.save(s, r.plan);
        return { fingerprint };
      }),
    prepare: (s: TransferInput<"transfer.prepareFolder">) =>
      Effect.gen(function* () {
        if (s.side !== "target") return yield* invalid("Only a target can prepare.");
        const { folderName } = s;
        const r = yield* beginFolder(s, yield* sessionFolders.plan({ folderName }));
        r.profiles = s.profiles;
        const entry: FolderCleanupPlan["pending"][number] = {
          state: "intent",
          item: { kind: "folder" },
        };
        r.plan.pending.push(entry);
        yield* store.transfers.save(s, r.plan);
        const workingDirectory = yield* sessionFolders.create({ folderName });
        entry.state = "owned";
        yield* store.transfers.save(s, r.plan);
        return { workingDirectory };
      }),
  };
};
