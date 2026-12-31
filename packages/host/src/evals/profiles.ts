import { createSqliteRuntimeProfileStore } from "../adapters/sqlite/runner-store/sqlite-runtime-profiles-store";
import { resolveRunnerStorePath } from "../adapters/sqlite/runner-store/sqlite-runner-store-connection";
import { HostOperationError } from "../effect/host-errors";
import { Effect } from "effect";
import { isModelDisabled } from "@openducktor/core";
import type { AgentModelDescriptor, RuntimeProfileSettings } from "@openducktor/contracts";
import { createNodeCommandTools } from "../composition/node/shared/node-host-environment";
import {
  createNodeRuntimeProfileService,
  type NodeRuntimeProfileSource,
} from "../composition/node/runner/node-runtime-profile-composition";
import { admitConfigDirScope, resolveOpenDucktorBaseDir } from "../config/openducktor-config-dir";
import {
  runnerStoreSchema,
  runnerIdentity,
} from "../adapters/sqlite/runner-store/sqlite-runner-store-schema";
import { openSqliteDrizzleConnection } from "../infrastructure/sqlite/sqlite-drizzle-client";
import { createNodeModelCatalogPreview } from "../adapters/runtimes/process-model-catalog-preview";
import { withoutOpenDucktorMcpEnvironment } from "../adapters/mcp/openducktor-mcp-environment";

export type NativeOptions = {
  runtime?: string | undefined;
  profile?: string | undefined;
  model?: string | undefined;
  effort?: string | undefined;
  list?: boolean | undefined;
  "allow-production-config"?: boolean | undefined;
};

export function selectProfile<
  T extends Pick<RuntimeProfileSettings, "id" | "runtimeKind" | "enabled">,
>(profiles: T[], options: NativeOptions) {
  const id = options.profile ?? options.runtime;
  const profile = profiles.find((p) => p.id === id);
  if (!profile?.enabled || (options.runtime && profile.runtimeKind !== options.runtime))
    throw new Error(
      `No enabled profile matches "${id}". Run bun run eval:subagents --list to see profile IDs.`,
    );
  return profile;
}

export function selectModel<
  T extends Pick<AgentModelDescriptor, "providerId" | "modelId" | "variants">,
>(models: T[], name: string, effort?: string) {
  const matches = models.filter(
    (m) => m.modelId === name || m.providerId + "/" + m.modelId === name,
  );
  const model = matches[0];
  if (!model || matches.length !== 1)
    throw new Error(
      `Model "${name}" is ${model ? "ambiguous" : "unavailable"}. Use --list and pass --model provider/model.`,
    );
  if (effort !== undefined && !model.variants.includes(effort))
    throw new Error(
      `Unsupported effort for "${name}". ${model.variants.length ? "Choose " + model.variants.join(", ") : "Omit --effort"}.`,
    );
  return model;
}

// The eval CLI only reads the runner's profiles. Opening a host would also run migrations.
export const readEvaluationProfile = (options: NativeOptions, cwd: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      if (options["allow-production-config"]) admitConfigDirScope("dev", true);
      const configRoot = resolveOpenDucktorBaseDir(
        options["allow-production-config"] ? "production" : "dev",
      );
      const databasePath = resolveRunnerStorePath(configRoot);
      const { session } = yield* openSqliteDrizzleConnection({
        databasePath,
        readOnly: true,
        config: { schema: runnerStoreSchema },
      }).pipe(
        Effect.mapError(
          (cause) =>
            new HostOperationError({
              operation: "eval.openRunner",
              message: `Cannot read ${databasePath} (${cause.message}). Set OPENDUCKTOR_CONFIG_DIR to the directory of an initialized runner. Use --allow-production-config for the production root.`,
              cause,
            }),
        ),
      );
      const readEnv = () => {
        const env = withoutOpenDucktorMcpEnvironment(process.env);
        delete env.ODT_EVAL_API_KEY;
        delete env.ODT_EVAL_URL;
        delete env.CODEX_THREAD_ID;
        delete env.OPENDUCKTOR_CONFIG_DIR;
        return env;
      };
      const profileStore = createSqliteRuntimeProfileStore({
        runnerStore: { withRunnerStore: (_operation, use) => use(session) },
      });
      const profiles = yield* profileStore.list();
      if (!options.runtime && !options.profile)
        return {
          list: profiles
            .filter((p) => p.enabled)
            .map(({ runtimeKind, id, name }) => ({ runtime: runtimeKind, profile: id, name })),
        };
      const profile = selectProfile(profiles, options);
      // Keep the selected profile in memory. The temporary host must not start any other profile.
      const runtimeProfileSource: NodeRuntimeProfileSource = {
        configRoot,
        profileStore: {
          list: () => Effect.succeed([profile]),
          getById: (id) => Effect.succeed(id === profile.id ? profile : null),
          listRemovedSummaries: () => Effect.succeed([]),
        },
      };
      const runtimeProfileService = createNodeRuntimeProfileService({
        ...runtimeProfileSource,
        readEnv,
      });
      const { toolDiscovery } = createNodeCommandTools({}, readEnv);
      const preview = createNodeModelCatalogPreview({
        runtimeProfileService,
        toolDiscovery,
        clientVersion: process.env.npm_package_version ?? "0.0.0",
      });
      const [identity] = yield* session.execute(
        (db) => db.select().from(runnerIdentity),
        "eval.runner",
      );
      if (!identity) throw new Error("Open OpenDucktor to initialize this runner.");
      const { models } = yield* preview({
        runnerId: identity.runnerId,
        repoPath: cwd,
        runtimeKind: profile.runtimeKind,
        runtimeProfileId: profile.id,
      });
      const enabled = models.filter((m) => !isModelDisabled(profile.disabledModels ?? [], m));
      if (options.list || !options.model)
        return {
          list: enabled.map((m) => ({
            model: m.providerId + "/" + m.modelId,
            efforts: m.variants,
          })),
        };
      const model = selectModel(enabled, options.model, options.effort);
      const { redact } = yield* runtimeProfileService.resolveLaunchSettingsById(profile.id, {
        includeSecrets: true,
      });
      return {
        profile,
        runtimeProfileSource,
        processEnv: readEnv(),
        redact,
        model,
        effort: options.effort,
      };
    }),
  );
