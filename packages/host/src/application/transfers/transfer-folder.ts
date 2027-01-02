import {
  type TransferFolder,
  type TransferMove,
  type TransferReview,
  transferOwnerOf,
  type WorkspaceSessionFolderTarget,
} from "@openducktor/contracts";
import type { TransferNative } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { withRunner, type RunnerConnection } from "../../ports/runner-registry-port";
import type { TransferFamily } from "../../ports/transfer-store-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import { readSessionFolderUsers } from "../workspaces/workspace-session-folder";
import type { TransferDependencies } from "./transfer-dependencies";
import {
  nativeOf,
  type OpenTransferPlace,
  type PlaceCopyInput,
  type PlaceReviewInput,
  profilesOf,
  type TransferPlaceInput,
} from "./transfer-place";
import { invalid, problem } from "./transfer-problem";

type FolderPlaceServices = Pick<TransferDependencies, "reviewKey" | "relay"> & {
  ownerReads: { store: Pick<WorkspaceSessionStorePort, "listForWorktreeOwnership"> };
};
type FolderOwner = Extract<TransferFamily["owner"], { kind: "workspace_session" }>;

/**
 * The name of the destination folder. The source runner and folder are part of it, so the review
 * and the move use the same name, and a session that returns to a runner gets a new folder.
 */
const transferFolderName = (
  services: Pick<TransferDependencies, "reviewKey">,
  owner: FolderOwner,
  sourceRunnerId: string,
  sourceDirectory: string,
) =>
  services
    .reviewKey(JSON.stringify(["session-folder", owner.sessionId, sourceRunnerId, sourceDirectory]))
    .slice(0, 32);

/**
 * The folder of a No project session. It reads no repository setting and runs no Git, because No
 * project has no repository.
 */
export const openFolderPlace = (
  services: FolderPlaceServices,
  input: TransferPlaceInput,
): ReturnType<OpenTransferPlace> =>
  Effect.gen(function* () {
    const { family } = input;
    const { owner, sourceTarget } = family;
    if (owner.kind !== "workspace_session" || sourceTarget?.kind !== "session_folder")
      return yield* invalid("Only a No project session has a session folder.");
    return {
      sourceInspection: {},
      // The destination does not exist before its preparation, so the runner reads its data folder.
      catalogDirectory: undefined,
      settingsKey: "",
      review: (reviewInput) =>
        reviewFolder(services, { ...input, ...reviewInput, owner, sourceTarget }),
    };
  });

/** Reviews the session folder, and adds it to the review. */
const reviewFolder = (
  services: FolderPlaceServices,
  {
    review,
    family,
    target,
    targetLabel,
    inspection,
    prepared,
    owner,
    sourceTarget,
  }: TransferPlaceInput &
    PlaceReviewInput & {
      owner: FolderOwner;
      sourceTarget: WorkspaceSessionFolderTarget;
    },
) =>
  Effect.gen(function* () {
    const folderName = transferFolderName(services, owner, family.runnerId, inspection.directory);
    const destination = yield* target.link.runner.invoke("transfer.inspect", {
      ...transferOwnerOf(owner),
      side: "target",
      sessions: [],
      profileIds: [],
      branch: null,
      prepared: prepared !== undefined,
      folderName,
    });
    for (const issue of destination.issues)
      review.blockers.push(
        problem(
          targetLabel,
          issue.message ?? issue.error ?? "The destination folder is not available.",
          "Move the data folder out of the repository, then review the move again.",
        ),
      );
    if (prepared !== undefined) destination.directory = prepared;
    const users = yield* readSessionFolderUsers(services.ownerReads.store, {
      runnerId: family.runnerId,
      workingDirectory: inspection.directory,
      sessionId: owner.sessionId,
    });
    const folder: TransferFolder = {
      sourceDirectory: inspection.directory,
      targetDirectory: destination.directory,
      activeSessions: users.active,
      archivedSessions: users.archived,
    };
    review.folder = folder;
    const sessions = inspection.sessions.map(nativeOf);
    return {
      destination,
      copy: (move: PlaceCopyInput) =>
        copyFolder(services, move, { review, owner, sourceTarget, folder, folderName, sessions }),
    };
  });

/** Captures the source folder, creates the destination folder, and copies every file to it. */
const copyFolder = (
  services: FolderPlaceServices,
  { source, target, moveId }: PlaceCopyInput,
  {
    review,
    owner: folderOwner,
    sourceTarget,
    folder,
    folderName,
    sessions,
  }: {
    review: TransferReview;
    owner: FolderOwner;
    sourceTarget: WorkspaceSessionFolderTarget;
    folder: TransferFolder;
    folderName: string;
    sessions: TransferNative[];
  },
) =>
  Effect.gen(function* () {
    const owner = transferOwnerOf(folderOwner);
    const { fingerprint } = yield* source.link.runner.invoke("transfer.captureFolder", {
      ...owner,
      moveId,
      side: "source",
      sourceTarget,
      sessions,
      keepsFolder: folder.activeSessions.length > 0,
    });
    const { workingDirectory } = yield* target.link.runner.invoke("transfer.prepareFolder", {
      ...owner,
      moveId,
      side: "target",
      folderName,
      profiles: profilesOf(review),
    });
    if (workingDirectory !== folder.targetDirectory)
      return yield* invalid("The destination folder changed. Review the move again.");
    yield* services.relay(owner, moveId, source.link, target.link, {
      kind: "folder",
      fingerprint,
    });
  });

/**
 * Answers the source runner after a committed move whose review did not keep the folder: it goes,
 * unless an active session uses it since then. The caller holds the connection. The folder stays
 * locked until the runner answers.
 */
export const settleSourceFolder = (
  services: Pick<TransferDependencies, "worktreeGates"> & {
    ownerReads: { store: Pick<WorkspaceSessionStorePort, "listForWorktreeOwnership"> };
    workspaceSessions: { store: Pick<WorkspaceSessionStorePort, "setSessionFolderState"> };
  },
  connection: RunnerConnection,
  move: TransferMove & { kind: "workspace_session" },
  directory: string,
) =>
  Effect.gen(function* () {
    const { runnerId } = connection.authority;
    yield* withRunner(connection, services.worktreeGates.acquireWorktreeLifecycle([directory]));
    const users = yield* readSessionFolderUsers(services.ownerReads.store, {
      runnerId,
      workingDirectory: directory,
      sessionId: move.sessionId,
    });
    const action = users.active.length > 0 ? "keep" : "remove";
    const reply = yield* connection.link.runner.invoke("transfer.settle", {
      ...transferOwnerOf(move),
      moveId: move.moveId,
      side: "source",
      decision: "committed",
      folder: { directory, action },
    });
    if (action === "remove" && !reply.failure)
      yield* services.workspaceSessions.store.setSessionFolderState({
        runnerId,
        workingDirectory: directory,
        folderState: "removed",
      });
    return reply;
  });
