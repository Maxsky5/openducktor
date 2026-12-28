import { OPENDUCKTOR_DEV_INSTANCE_ENV, resolveDevelopmentInstanceId } from "@openducktor/host";
import { Effect } from "effect";
import {
  type ElectronError,
  electronLifecycleFailure,
  type ElectronLifecycleError,
  isElectronError,
} from "../effect/electron-errors";
import {
  configureElectronAppIdentity,
  type ElectronProfileKind,
  resolveElectronProfileKind,
} from "./electron-app-identity";

const DEVELOPMENT_INSTANCE_CONFLICT_MESSAGE =
  "OpenDucktor Electron development is already running for this worktree.";

type ElectronDevelopmentInstanceLogger = {
  info(message: string): Effect.Effect<void, Error>;
};

type ClaimElectronDevelopmentInstanceOptions = {
  logger: ElectronDevelopmentInstanceLogger;
  profileKind: ElectronProfileKind;
  requestSingleInstanceLock(): boolean;
};

type ElectronDevelopmentInstanceApp = {
  isPackaged: boolean;
  requestSingleInstanceLock(): boolean;
  setName(name: string): void;
  setPath(name: "userData" | "sessionData", value: string): void;
};

type PrepareElectronDevelopmentInstanceOptions = {
  app: ElectronDevelopmentInstanceApp;
  appName: string;
  logger: ElectronDevelopmentInstanceLogger;
  processEnv?: NodeJS.ProcessEnv;
  workspaceRoot: string;
};

export type ElectronDevelopmentInstanceClaim = "duplicate" | "primary";

const resolveElectronDevelopmentInstanceIdEffect = (
  profileKind: ElectronProfileKind,
  workspaceRoot: string,
) => {
  if (profileKind === "production") {
    return Effect.succeed(undefined);
  }

  return Effect.try({
    try: () => resolveDevelopmentInstanceId(workspaceRoot),
    catch: electronLifecycleFailure("electron.main.resolve-development-instance"),
  });
};

export const claimElectronDevelopmentInstanceEffect = ({
  logger,
  profileKind,
  requestSingleInstanceLock,
}: ClaimElectronDevelopmentInstanceOptions): Effect.Effect<
  ElectronDevelopmentInstanceClaim,
  ElectronLifecycleError
> =>
  Effect.gen(function* () {
    if (profileKind === "production") {
      return "primary";
    }

    const claimed = yield* Effect.try({
      try: requestSingleInstanceLock,
      catch: electronLifecycleFailure("electron.main.claim-development-instance"),
    });
    if (claimed) {
      return "primary";
    }

    yield* logger
      .info(DEVELOPMENT_INSTANCE_CONFLICT_MESSAGE)
      .pipe(
        Effect.mapError(
          electronLifecycleFailure("electron.main.log-development-instance-conflict"),
        ),
      );
    return "duplicate";
  });

export const prepareElectronDevelopmentInstanceEffect = ({
  app,
  appName,
  logger,
  processEnv = process.env,
  workspaceRoot,
}: PrepareElectronDevelopmentInstanceOptions): Effect.Effect<
  ElectronDevelopmentInstanceClaim,
  ElectronError
> =>
  Effect.gen(function* () {
    const profileKind = resolveElectronProfileKind(app.isPackaged);
    const developmentInstanceId = yield* resolveElectronDevelopmentInstanceIdEffect(
      profileKind,
      workspaceRoot,
    );
    yield* Effect.try({
      try: () =>
        configureElectronAppIdentity(app, {
          appName,
          developmentInstanceId,
          processEnv,
          profileKind,
        }),
      catch: (cause) =>
        isElectronError(cause)
          ? cause
          : electronLifecycleFailure("electron.main.configure-app-identity")(cause),
    });
    if (developmentInstanceId) {
      processEnv[OPENDUCKTOR_DEV_INSTANCE_ENV] = developmentInstanceId;
    }
    return yield* claimElectronDevelopmentInstanceEffect({
      logger,
      profileKind,
      requestSingleInstanceLock: () => app.requestSingleInstanceLock(),
    });
  });
