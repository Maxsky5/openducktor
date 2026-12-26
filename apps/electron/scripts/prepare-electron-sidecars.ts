import type { Stats } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mcpRelayFileName } from "@openducktor/mcp-relay";
import { copyMcpRelay, prepareMcpRelay } from "@openducktor/mcp-relay/build";
import { Effect } from "effect";
import { runElectronEffect } from "../src/effect/electron-boundary";
import {
  ElectronOperationError,
  type ElectronValidationError,
  errorMessage,
} from "../src/effect/electron-errors";
import {
  type ElectronReleaseArch,
  type ElectronReleasePlatform,
  assertMatchingElectronReleaseHost,
  resolveHostReleaseArch,
  resolveHostReleasePlatform,
} from "./electron-release-targets";
import {
  type ElectronSidecarId,
  electronSidecarDisplayName,
  electronSidecarExecutableName,
} from "./electron-sidecar-manifest";

type ElectronSidecarBuildPlan = {
  outputDirectory: string;
  outputPaths: Record<ElectronSidecarId, string>;
  relayFileName: string;
};

type PreparedElectronSidecar = {
  id: ElectronSidecarId;
  outputPath: string;
};

type ResolveElectronSidecarBuildPlanInput = {
  arch: ElectronReleaseArch;
  electronPackageDirectory: string;
  platform: ElectronReleasePlatform;
};

type PrepareElectronSidecarsInput = ResolveElectronSidecarBuildPlanInput & {
  stageRelay?: (plan: ElectronSidecarBuildPlan) => void;
};

const NODE_PLATFORMS = {
  linux: "linux",
  macos: "darwin",
  windows: "win32",
} satisfies Record<ElectronReleasePlatform, NodeJS.Platform>;

export const resolveElectronSidecarBuildPlan = ({
  arch,
  electronPackageDirectory,
  platform,
}: ResolveElectronSidecarBuildPlanInput): ElectronSidecarBuildPlan => {
  const outputDirectory = join(electronPackageDirectory, "build", "sidecars");
  const outputPaths = {
    "openducktor-mcp": join(
      outputDirectory,
      electronSidecarExecutableName("openducktor-mcp", platform),
    ),
  } satisfies Record<ElectronSidecarId, string>;

  return {
    outputDirectory,
    outputPaths,
    relayFileName: mcpRelayFileName(NODE_PLATFORMS[platform], arch),
  };
};

const assertSidecarFileEffect = ({
  label,
  path,
  platform,
}: {
  label: string;
  path: string;
  platform: ElectronReleasePlatform;
}): Effect.Effect<Stats, ElectronOperationError> =>
  Effect.tryPromise({
    try: async () => {
      const metadata = await stat(path);
      if (!metadata.isFile()) {
        throw new Error("expected a file but found a non-file entry");
      }
      if (metadata.size === 0) {
        throw new Error("expected a non-empty file");
      }
      if (platform !== "windows" && process.platform !== "win32" && (metadata.mode & 0o111) === 0) {
        throw new Error("expected an executable file");
      }
      return metadata;
    },
    catch: (cause) =>
      new ElectronOperationError({
        operation: "electron.sidecar.verify-staged",
        message: `${label} is invalid: ${errorMessage(cause)}. Expected path: ${path}`,
        path,
        platform,
        cause,
      }),
  });

/** Builds the relay of this host, unless a release job supplies it, and names it as the sidecar. */
const stageMcpRelay = ({ outputPaths, relayFileName }: ElectronSidecarBuildPlan): void =>
  copyMcpRelay(prepareMcpRelay(relayFileName), outputPaths["openducktor-mcp"]);

const resetSidecarOutputEffect = (
  plan: ElectronSidecarBuildPlan,
): Effect.Effect<void, ElectronOperationError> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => rm(plan.outputDirectory, { force: true, recursive: true }),
      catch: (cause) =>
        new ElectronOperationError({
          operation: "electron.sidecar.clean-output",
          message: errorMessage(cause),
          path: plan.outputDirectory,
          cause,
        }),
    });
    yield* Effect.tryPromise({
      try: () => mkdir(plan.outputDirectory, { recursive: true }),
      catch: (cause) =>
        new ElectronOperationError({
          operation: "electron.sidecar.create-output",
          message: errorMessage(cause),
          path: plan.outputDirectory,
          cause,
        }),
    });
  });

const stageAndVerifyMcpSidecarEffect = ({
  plan,
  platform,
  stage,
}: {
  stage: (plan: ElectronSidecarBuildPlan) => void;
  plan: ElectronSidecarBuildPlan;
  platform: ElectronReleasePlatform;
}): Effect.Effect<PreparedElectronSidecar, ElectronOperationError> =>
  Effect.gen(function* () {
    const outputPath = plan.outputPaths["openducktor-mcp"];
    yield* Effect.try({
      try: () => stage(plan),
      catch: (cause) =>
        new ElectronOperationError({
          operation: "electron.sidecar.stage-mcp",
          message: errorMessage(cause),
          path: outputPath,
          platform,
          cause,
        }),
    });
    yield* assertSidecarFileEffect({
      label: "OpenDucktor MCP sidecar",
      path: outputPath,
      platform,
    });

    return { id: "openducktor-mcp", outputPath };
  });

export const prepareElectronSidecarsEffect = ({
  stageRelay = stageMcpRelay,
  ...input
}: PrepareElectronSidecarsInput): Effect.Effect<
  {
    plan: ElectronSidecarBuildPlan;
    sidecars: PreparedElectronSidecar[];
  },
  ElectronOperationError | ElectronValidationError
> =>
  Effect.gen(function* () {
    yield* assertMatchingElectronReleaseHost(input);
    const plan = resolveElectronSidecarBuildPlan(input);

    yield* resetSidecarOutputEffect(plan);
    const mcpSidecar = yield* stageAndVerifyMcpSidecarEffect({
      plan,
      platform: input.platform,
      stage: stageRelay,
    });

    return {
      plan,
      sidecars: [mcpSidecar],
    };
  });

export const prepareElectronSidecars = (
  input: PrepareElectronSidecarsInput,
): Promise<{
  plan: ElectronSidecarBuildPlan;
  sidecars: PreparedElectronSidecar[];
}> => runElectronEffect(prepareElectronSidecarsEffect(input));

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const electronPackageDirectory = dirname(scriptDirectory);

if (import.meta.main) {
  try {
    const prepared = await prepareElectronSidecars({
      arch: resolveHostReleaseArch(process.arch),
      electronPackageDirectory,
      platform: resolveHostReleasePlatform(process.platform),
    });
    for (const sidecar of prepared.sidecars) {
      console.log(
        `Prepared ${electronSidecarDisplayName(sidecar.id)} sidecar: ${sidecar.outputPath}`,
      );
    }
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}
