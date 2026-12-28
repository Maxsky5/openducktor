import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import { loadConnection, saveConnection } from "./connection-storage";
import { memoryProtectedStorage } from "./connection.test-support";
import type { AzureDevOpsProtectedStorage } from "./protected-storage";

// A read must not open validated persistence, which can show a Keychain prompt.
const load = (readConnection: AzureDevOpsProtectedStorage["readConnection"]) =>
  loadConnection(
    {
      ...memoryProtectedStorage(),
      readConnection,
      open: () => Effect.die("Unexpected persistence validation"),
    },
    "scope",
  );

describe("Azure DevOps connection storage", () => {
  test("reads a connection without opening validated persistence", async () => {
    const saved = { kind: "server_pat", pat: "saved" };
    expect(await Effect.runPromise(load(() => Effect.succeed(JSON.stringify(saved))))).toEqual({
      kind: "server_pat",
      pat: "saved",
    });
    expect(await Effect.runPromise(load(() => Effect.succeed(null)))).toBeNull();
  });

  test("preserves a protected storage read failure", async () => {
    const readFailure = new HostOperationError({
      operation: "azureDevOps.connection.load",
      message: "Cannot read the secure connection",
    });
    const failure = await Effect.runPromise(Effect.flip(load(() => Effect.fail(readFailure))));
    expect(failure).toBe(readFailure);
  });

  test.each([JSON.stringify({ kind: "server_pat" }), ""])(
    "reports the invalid record %p instead of a missing connection",
    async (record) => {
      const failure = await Effect.runPromise(Effect.flip(load(() => Effect.succeed(record))));
      expect(failure.operation).toBe("azureDevOps.connection.decode");
      expect(failure.message).toContain("protected Azure DevOps connection record is invalid");
    },
  );

  test("preserves a protected storage open failure", async () => {
    const openFailure = new HostOperationError({
      operation: "azureDevOps.protectedStorage.open",
      message: "Credential store unavailable",
    });
    const failure = await Effect.runPromise(
      Effect.flip(
        saveConnection(
          { ...memoryProtectedStorage(), open: () => Effect.fail(openFailure) },
          "scope",
          { kind: "server_pat", pat: "pat" },
        ),
      ),
    );
    expect(failure).toBe(openFailure);
  });

  test("reports a protected storage save failure", async () => {
    const protectedStorage: AzureDevOpsProtectedStorage = {
      ...memoryProtectedStorage(),
      open: () =>
        Effect.succeed({
          load: async () => null,
          delete: async () => false,
          save: async () => {
            throw new Error("Disk full");
          },
        }),
    };
    const failure = await Effect.runPromise(
      Effect.flip(saveConnection(protectedStorage, "scope", { kind: "server_pat", pat: "pat" })),
    );
    expect(failure).toMatchObject({
      operation: "azureDevOps.connection.save",
      message: "Disk full",
    });
  });
});
