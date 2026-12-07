import { describe, expect, test } from "bun:test";
import type { IPersistence } from "@azure/msal-node-extensions";
import { Effect } from "effect";
import { createRuntimeProfileSecretStore } from "./runtime-profile-secret-store";

const createFakeOsKeyring = () => {
  const records = new Map<string, string>();
  const openedAccounts: Array<{ serviceName: string; accountName: string; cachePath: string }> = [];

  const openPersistence = async ({
    cachePath,
    serviceName,
    accountName,
  }: {
    cachePath: string;
    serviceName: string;
    accountName: string;
    providerLabel: string;
  }): Promise<IPersistence> => {
    openedAccounts.push({ serviceName, accountName, cachePath });
    const key = `${serviceName}\0${accountName}`;
    return {
      save: async (contents: string) => {
        records.set(key, contents);
      },
      load: async () => records.get(key) ?? null,
      delete: async () => records.delete(key),
      reloadNecessary: async () => false,
      getFilePath: () => cachePath,
      getLogger: () => {
        throw new Error("Unused in test");
      },
      verifyPersistence: async () => true,
      createForPersistenceValidation: async () => {
        throw new Error("Unused in test");
      },
    };
  };

  return { openPersistence, openedAccounts };
};

describe("createRuntimeProfileSecretStore", () => {
  test("namespaces OS secure-store accounts by resolved config directory", async () => {
    const keyring = createFakeOsKeyring();
    const prodStore = createRuntimeProfileSecretStore({
      configDir: "/Users/me/.openducktor",
      openPersistence: keyring.openPersistence,
    });
    const prodWithSlashStore = createRuntimeProfileSecretStore({
      configDir: "/Users/me/.openducktor/",
      openPersistence: keyring.openPersistence,
    });
    const devStore = createRuntimeProfileSecretStore({
      configDir: "/Users/me/.openducktor-dev",
      openPersistence: keyring.openPersistence,
    });

    await Effect.runPromise(prodStore.save("claude", { ANTHROPIC_API_KEY: "prod-secret" }));
    await Effect.runPromise(devStore.save("claude", { ANTHROPIC_API_KEY: "dev-secret" }));

    expect(await Effect.runPromise(prodStore.read("claude"))).toEqual({
      ANTHROPIC_API_KEY: "prod-secret",
    });
    expect(await Effect.runPromise(prodWithSlashStore.read("claude"))).toEqual({
      ANTHROPIC_API_KEY: "prod-secret",
    });
    expect(await Effect.runPromise(devStore.read("claude"))).toEqual({
      ANTHROPIC_API_KEY: "dev-secret",
    });

    // Deleting in dev leaves prod untouched.
    await Effect.runPromise(devStore.delete("claude"));
    expect(await Effect.runPromise(devStore.read("claude"))).toBeNull();
    expect(await Effect.runPromise(prodStore.read("claude"))).toEqual({
      ANTHROPIC_API_KEY: "prod-secret",
    });

    const accounts = new Set(keyring.openedAccounts.map((entry) => entry.accountName));
    expect(accounts.size).toBe(2);
    for (const account of accounts) {
      expect(account).toMatch(/^[0-9a-f]{16}:claude$/);
    }
  });
});
