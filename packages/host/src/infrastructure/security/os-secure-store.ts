import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IPersistence } from "@azure/msal-node-extensions";
import type { ICachePlugin, TokenCacheContext } from "@azure/msal-node";
import { Effect } from "effect";
import { HostValidationError, toHostOperationError } from "../../effect/host-errors";
import {
  createHeadlessSecrets,
  encryptedId,
  encryptedPath,
  recordExists,
  type HeadlessSecrets,
  type SecureAccount,
} from "./headless-secret-store";
import { lockAccount } from "../local-ipc/operation-guard";

export type SecurePersistence = Pick<IPersistence, "load" | "save" | "delete">;
export type StoreRecord = SecureAccount & {
  configDir: string;
  cachePath: string;
  providerLabel: string;
  headless?: HeadlessSecrets | undefined;
};

const nativeStore = async ({
  cachePath,
  serviceName,
  accountName,
  providerLabel,
}: StoreRecord): Promise<IPersistence> => {
  const {
    DataProtectionScope,
    FilePersistenceWithDataProtection,
    KeychainPersistence,
    LibSecretPersistence,
  } = await import("@azure/msal-node-extensions");
  // PersistenceCreator validates through a shared test.cache file and credential.
  // Concurrent opens can overwrite or delete that validation data.
  switch (process.platform) {
    case "darwin":
      return KeychainPersistence.create(cachePath, serviceName, accountName);
    case "win32":
      return FilePersistenceWithDataProtection.create(cachePath, DataProtectionScope.CurrentUser);
    case "linux":
      // `create` writes the marker that pins this account to libsecret. Check access before that,
      // so an unavailable Secret Service leaves the encrypted store selectable.
      if (!(await recordExists(cachePath))) {
        const probe = await mkdtemp(join(tmpdir(), "odt-secret-service-"));
        try {
          await (
            await LibSecretPersistence.create(join(probe, "marker"), serviceName, accountName)
          ).load();
        } finally {
          await rm(probe, { recursive: true, force: true });
        }
      }
      return LibSecretPersistence.create(cachePath, serviceName, accountName);
    default:
      throw new Error(`${providerLabel} credential storage is unavailable on ${process.platform}.`);
  }
};

/** A marker always pins its store. Never try the other backend after a failed open. */
const encryptedStore = async (record: StoreRecord) => {
  const { configDir, cachePath, headless } = record;
  const [native, encrypted] = await Promise.all([
    recordExists(cachePath),
    recordExists(encryptedPath(configDir, record)),
  ]);
  if (native && encrypted)
    throw new Error(
      "Both an OS marker and an encrypted file exist for this credential. Restore one consistent set of credentials.",
    );
  if (native) return null;
  if (encrypted && !headless)
    throw new Error(
      "This credential requires --secret-key-file. Supply the original external key file.",
    );
  if (!headless) return null;
  if (headless.root !== configDir)
    throw new Error("The secret key belongs to a different configuration directory.");
  return headless.record(record);
};

const openNative = async (record: StoreRecord) => {
  const pinned = await recordExists(record.cachePath);
  try {
    return await nativeStore(record);
  } catch {
    throw new Error(
      pinned
        ? `This ${record.providerLabel} credential belongs to the OS secure store, which is unavailable. Restore the keychain or libsecret. --secret-key-file cannot replace it.`
        : `The OS secure store for ${record.providerLabel} is unavailable. Restore the keychain or libsecret. On headless Linux, configure --secret-key-file for new credentials.`,
    );
  }
};

export const openOsSecurePersistence = async (record: StoreRecord): Promise<SecurePersistence> => {
  const encrypted = await encryptedStore(record);
  return encrypted ?? openNative(record);
};

const encryptedCachePlugin = (
  root: string,
  account: SecureAccount,
  store: SecurePersistence,
): ICachePlugin => {
  const locks = new WeakMap<TokenCacheContext, () => Promise<void>>();
  return {
    async beforeCacheAccess(context) {
      const release = await lockAccount(root, encryptedId(account));
      try {
        const saved = await store.load();
        context.tokenCache.deserialize(saved ?? "{}");
        locks.set(context, release);
      } catch (error) {
        await release();
        throw error;
      }
    },
    async afterCacheAccess(context) {
      const release = locks.get(context);
      // MSAL also calls afterCacheAccess from finally when beforeCacheAccess failed.
      if (!release) return;
      locks.delete(context);
      try {
        if (context.cacheHasChanged) await store.save(context.tokenCache.serialize());
      } finally {
        await release();
      }
    },
  };
};

export const openMsalCachePlugin = async (record: StoreRecord): Promise<ICachePlugin> => {
  const encrypted = await encryptedStore(record);
  if (encrypted) return encryptedCachePlugin(record.configDir, record, encrypted);
  const store = await openNative(record);
  const { PersistenceCachePlugin } = await import("@azure/msal-node-extensions");
  return new PersistenceCachePlugin(store);
};

/** The operator supplies a key only on a Linux host without Secret Service. */
export const openHeadlessSecrets = (
  root: string,
  keyFile: string | undefined,
  accounts: () => Promise<readonly SecureAccount[]>,
) =>
  Effect.gen(function* () {
    if (!keyFile) return undefined;
    if (process.platform !== "linux")
      return yield* new HostValidationError({
        field: "secret-key-file",
        message:
          "--secret-key-file is for Linux without a keychain. Use the operating system credential store on this machine.",
      });
    const headless = createHeadlessSecrets(root, keyFile, accounts);
    yield* Effect.tryPromise({
      try: headless.validate,
      catch: (cause) => toHostOperationError(cause, "credentials.open"),
    });
    return headless;
  });
