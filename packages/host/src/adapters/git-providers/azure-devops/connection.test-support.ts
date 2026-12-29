import type { AuthenticationResult, DeviceCodeRequest } from "@azure/msal-node";
import { Effect } from "effect";
import type { AzureDevOpsCredentialIndex, AzureDevOpsCredentialScope } from "./credential-index";
import type { AzureDevOpsProtectedStorage } from "./protected-storage";

/** Keeps each record under `<scope>:<record>`. */
export const memoryProtectedStorage = (
  records = new Map<string, string>(),
): AzureDevOpsProtectedStorage => ({
  cachePlugin: () => Effect.die("unexpected cache access"),
  readConnection: (scope) => Effect.sync(() => records.get(`${scope}:connection`) ?? null),
  open: (scope, record) =>
    Effect.succeed({
      save: async (contents) => void records.set(`${scope}:${record}`, contents),
      load: async () => records.get(`${scope}:${record}`) ?? null,
      delete: async () => records.delete(`${scope}:${record}`),
    }),
});

/** Keeps each entry under its scope, which starts with the workspace ID. */
export const memoryCredentialIndex = (
  scopes = new Map<string, AzureDevOpsCredentialScope>(),
): AzureDevOpsCredentialIndex => ({
  register: (_workspaceId, credential) =>
    Effect.sync(() => void scopes.set(credential.scope, credential)),
  list: (workspaceId) =>
    Effect.sync(() =>
      [...scopes.values()].filter(({ scope }) => scope.startsWith(`${workspaceId}\n`)),
    ),
  forget: (_workspaceId, scope) => Effect.sync(() => void scopes.delete(scope)),
});

export const sendDeviceCode = (request: DeviceCodeRequest) =>
  request.deviceCodeCallback({
    verificationUri: "https://microsoft.com/devicelogin",
    userCode: "CODE",
    expiresIn: 900,
    interval: 5,
    message: "Sign in",
    deviceCode: "device",
  });

export const signInResult = (homeAccountId: string): AuthenticationResult => ({
  authority: "https://login.microsoftonline.com/common",
  uniqueId: homeAccountId,
  tenantId: "tenant",
  scopes: [],
  account: {
    homeAccountId,
    environment: "login.windows.net",
    tenantId: "tenant",
    username: `${homeAccountId}@example.test`,
    localAccountId: homeAccountId,
  },
  idToken: "",
  idTokenClaims: {},
  accessToken: `access-${homeAccountId}`,
  fromCache: false,
  expiresOn: null,
  correlationId: "correlation",
  tokenType: "Bearer",
});
