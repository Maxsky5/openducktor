import { Effect } from "effect";
import { z } from "zod";
import {
  type ErrorOf,
  findInCauseChain,
  HostOperationError,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../effect/host-errors";

export const SESSION_FOLDER_ERRORS = [HostOperationError, HostValidationError] as const;
export type SessionFolderError = ErrorOf<typeof SESSION_FOLDER_ERRORS>;

/** The data folder of a runner is in a Git repository, so its agents would work in that one. */
export type DataFolderInRepository = { dataFolder: string; repositoryPath: string };

const DATA_FOLDER_FIELD = "dataFolder";
const dataFolderRefusalSchema = z.object({
  field: z.literal(DATA_FOLDER_FIELD),
  details: z.object({ dataFolder: z.string(), repositoryPath: z.string() }),
});

/** The refusal of a data folder in a repository, with a label of its runner. */
export const dataFolderInRepositoryError = (
  refusal: DataFolderInRepository,
  runner = "this runner",
  cause?: unknown,
): HostValidationErrorAggregate =>
  new HostValidationError({
    field: DATA_FOLDER_FIELD,
    message: `The data folder of ${runner} is in a Git repository. Data folder: ${refusal.dataFolder}. Repository: ${refusal.repositoryPath}. Move the OpenDucktor data folder out of this repository, then try again.`,
    details: refusal,
    cause,
  });

/** Reads the refusal from a failure of the runner, also after it crossed the runner link. */
export const readDataFolderInRepository = (cause: unknown): DataFolderInRepository | null => {
  const refusal = findInCauseChain(
    cause,
    (link): link is z.infer<typeof dataFolderRefusalSchema> =>
      dataFolderRefusalSchema.safeParse(link).success,
  );
  return refusal?.details ?? null;
};

/**
 * The folders of the No project sessions in the data folder of a runner. Each folder is a direct
 * child of one root. The server calls these methods as runner operations.
 */
export type SessionFoldersPort = {
  /** Creates an empty folder and returns its real path. It fails when the folder exists. */
  create(input: { folderName: string }): Effect.Effect<string, SessionFolderError>;
  /** Keeps an existing folder with its files, or creates an empty folder at the same path. */
  recreate(input: { workingDirectory: string }): Effect.Effect<string, SessionFolderError>;
  /**
   * The directories that are in the session folders, as the input names them. A repository must not
   * use such a directory, because the removal of a session folder would delete it.
   */
  findInside(input: {
    directories: readonly string[];
  }): Effect.Effect<readonly string[], SessionFolderError>;
  /** Removes the folder only when it is empty. A missing folder counts as removed. */
  discardEmpty(input: {
    workingDirectory: string;
  }): Effect.Effect<{ removed: boolean }, SessionFolderError>;
  /** Removes the folder and its files. A missing folder is not an error. */
  remove(input: { workingDirectory: string }): Effect.Effect<void, SessionFolderError>;
};

/** Refuses a repository or a worktree in the session folders. */
export const requireOutsideSessionFolders = (
  folders: Pick<SessionFoldersPort, "findInside">,
  directory: string,
): Effect.Effect<void, SessionFolderError> =>
  folders.findInside({ directories: [directory] }).pipe(
    Effect.flatMap((inside) =>
      inside.length === 0
        ? Effect.void
        : Effect.fail(
            new HostValidationError({
              field: "workingDirectory",
              message: `This folder is in the session folders of OpenDucktor: ${directory}. OpenDucktor can delete it with its No project session. Move the repository or the worktree to another folder, then try again.`,
            }),
          ),
    ),
  );

export type SessionFolderEntry = { path: string; kind: "file" | "directory" };

/** The session folders of the machine of a runner. */
export type MachineSessionFoldersPort = SessionFoldersPort & {
  /** The data folder of the runner, where a catalog read for a session without a folder runs. */
  dataFolder(): Effect.Effect<string, SessionFolderError>;
  /** The real path of the folder that holds the session folders. It can be missing. */
  root(): Effect.Effect<string, SessionFolderError>;
  /** The path of a new folder. It makes the repository check and creates nothing. */
  plan(input: { folderName: string }): Effect.Effect<string, SessionFolderError>;
  /** The real path of an existing session folder. It fails for a missing or another folder. */
  requireFolder(workingDirectory: string): Effect.Effect<string, SessionFolderError>;
  /**
   * The files and folders of a session folder, with `/` between the parts of a path. `.git` and
   * `node_modules` have no content in the list, because they can hold very many files. A link is a
   * file, and the list does not follow it.
   */
  listEntries(workingDirectory: string): Effect.Effect<SessionFolderEntry[], SessionFolderError>;
  /** The real paths of the existing session folders. */
  listFolders(): Effect.Effect<string[], SessionFolderError>;
};
