import { createHash } from "node:crypto";
import path from "node:path";
import { readdir } from "node:fs/promises";
import {
  recordExists,
  type HeadlessSecrets,
} from "../../../infrastructure/security/headless-secret-store";
import type { ICachePlugin } from "@azure/msal-node";
import { Effect } from "effect";
import { toHostOperationError } from "../../../effect/host-errors";
import {
  openOsSecurePersistence,
  openMsalCachePlugin,
  type SecurePersistence,
} from "../../../infrastructure/security/os-secure-store";

const AZURE_SERVICE = "OpenDucktor Azure DevOps";

export type AzureDevOpsProtectedStorage = {
  cachePlugin(scope: string): Effect.Effect<ICachePlugin, ReturnType<typeof toHostOperationError>>;
  readConnection(
    scope: string,
  ): Effect.Effect<string | null, ReturnType<typeof toHostOperationError>>;
  open(
    scope: string,
    record: "connection" | "msal",
  ): Effect.Effect<SecurePersistence, ReturnType<typeof toHostOperationError>>;
};

export const createAzureDevOpsProtectedStorage = ({
  configDir,
  headless,
}: {
  configDir: string;
  headless?: HeadlessSecrets | undefined;
}) => {
  const directory = path.join(configDir, "credentials", "azure-devops");
  const recordName = (scope: string, record: "connection" | "msal") => {
    const key = createHash("sha256").update(scope).digest("hex");
    return `${key}.${record}`;
  };
  const recordPath = (name: string) => path.join(directory, `${name}.cache`);

  const account = (scope: string, record: "connection" | "msal") => {
    const name = recordName(scope, record);
    return {
      configDir,
      headless,
      cachePath: recordPath(name),
      serviceName: AZURE_SERVICE,
      accountName: name,
      providerLabel: "Azure DevOps",
    };
  };

  const createPersistence = (scope: string, record: "connection" | "msal") =>
    openOsSecurePersistence(account(scope, record));
  return {
    cachePlugin: (scope) =>
      Effect.tryPromise({
        try: () => openMsalCachePlugin(account(scope, "msal")),
        catch: (cause) => toHostOperationError(cause, "azureDevOps.connection.loadMsalPersistence"),
      }),
    readConnection(scope: string) {
      return Effect.tryPromise({
        try: async () => {
          const persistence = await createPersistence(scope, "connection");
          return persistence.load();
        },
        catch: (cause) => toHostOperationError(cause, "azureDevOps.connection.load"),
      });
    },
    open(scope: string, record: "connection" | "msal") {
      return Effect.tryPromise({
        try: () => createPersistence(scope, record),
        catch: (cause) =>
          toHostOperationError(cause, "azureDevOps.protectedStorage.open", {
            record,
            message: "The operating system secure credential store is unavailable.",
          }),
      });
    },
  } satisfies AzureDevOpsProtectedStorage;
};

/** The Azure credential index names each marker with the SHA-256 hash of its scope. */
export const azureCredentialAccounts = async (root: string) => {
  const directory = path.join(root, "credentials", "azure-devops", "workspace-scopes");
  if (!(await recordExists(directory))) return [];
  const accounts = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const name of await readdir(path.join(directory, entry.name))) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      for (const suffix of ["connection", "msal"])
        accounts.push({
          serviceName: AZURE_SERVICE,
          accountName: name.slice(0, 64) + "." + suffix,
        });
    }
  }
  return accounts;
};
