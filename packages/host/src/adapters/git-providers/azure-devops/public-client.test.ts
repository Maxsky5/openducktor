import { expect, test } from "bun:test";
import { Effect } from "effect";
import { createAzureDevOpsPublicClient } from "./public-client";

test("Azure account discovery reports a failure to read the selected protected cache", async () => {
  const client = await Effect.runPromise(
    createAzureDevOpsPublicClient(
      "client-id",
      {
        cachePlugin: (scope) =>
          Effect.succeed({
            beforeCacheAccess: async () => {
              throw new Error(`Locked cache for ${scope}`);
            },
            afterCacheAccess: async () => {},
          }),
        readConnection: () => Effect.succeed(null),
        open: () => Effect.die("unexpected direct cache access"),
      },
      "workspace-a",
    ),
  );

  await expect(client.getAllAccounts()).rejects.toThrow("Locked cache for workspace-a");
});
