import { PublicClientApplication } from "@azure/msal-node";
import { Effect } from "effect";
import type { HostError } from "../../../effect/host-errors";
import type { AzureDevOpsProtectedStorage } from "./protected-storage";

const AUTHORITY = "https://login.microsoftonline.com/common";

type AzureDevOpsPublicClient = Pick<
  PublicClientApplication,
  "acquireTokenByDeviceCode" | "acquireTokenSilent" | "getAllAccounts"
>;

export type AzureDevOpsPublicClientFactory = (
  clientId: string,
  protectedStorage: AzureDevOpsProtectedStorage,
  scope: string,
) => Effect.Effect<AzureDevOpsPublicClient, HostError>;

export const createAzureDevOpsPublicClient: AzureDevOpsPublicClientFactory = (
  clientId,
  protectedStorage,
  scope,
) =>
  Effect.gen(function* () {
    const cachePlugin = yield* protectedStorage.cachePlugin(scope);
    return new PublicClientApplication({
      auth: { clientId, authority: AUTHORITY },
      cache: {
        cachePlugin,
      },
    });
  });
