import { expect, mock, onTestFinished, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHeadlessSecrets, recordExists } from "./headless-secret-store";
import { openOsSecurePersistence } from "./os-secure-store";

// The extensions load keytar, which needs libsecret. A Linux machine without libsecret, such as a CI
// runner, has no keytar to restore later, so these tests give it an empty one.
const extensionsRequire = createRequire(
  Bun.resolveSync("@azure/msal-node-extensions", import.meta.dir),
);
try {
  extensionsRequire("keytar");
} catch {
  mock.module(extensionsRequire.resolve("keytar"), () => ({ default: {} }));
}
const { LibSecretPersistence } = await import("@azure/msal-node-extensions");

const unixTest = test.skipIf(process.platform === "win32");

/** libsecret loads, but no Secret Service answers. */
const withoutSecretService = async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  const load = spyOn(LibSecretPersistence.prototype, "load").mockRejectedValue(
    new Error("Cannot autolaunch D-Bus"),
  );
  const parent = await mkdtemp(join(tmpdir(), "odt-secret-service-test-"));
  onTestFinished(async () => {
    load.mockRestore();
    Object.defineProperty(process, "platform", platform);
    await rm(parent, { recursive: true, force: true });
  });
  const root = join(parent, "profile");
  await mkdir(root);
  const keyFile = join(parent, "key");
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
  const record = {
    configDir: root,
    serviceName: "OpenDucktor Runner",
    accountName: "new",
    providerLabel: "Runner",
    cachePath: join(root, "new.cache"),
  };
  return { load, record, headless: createHeadlessSecrets(root, keyFile, async () => []) };
};

unixTest("an unavailable Secret Service leaves the encrypted store selectable", async () => {
  const { record, headless } = await withoutSecretService();
  await expect(openOsSecurePersistence(record)).rejects.toThrow("configure --secret-key-file");
  expect(await recordExists(record.cachePath)).toBe(false);

  const store = await openOsSecurePersistence({ ...record, headless });
  await store.save("synthetic-value");
  expect(await store.load()).toBe("synthetic-value");
  expect(await recordExists(record.cachePath)).toBe(false);
});

unixTest("a working Secret Service pins a new credential to the OS store", async () => {
  const { load, record } = await withoutSecretService();
  load.mockResolvedValue(null);
  expect(await openOsSecurePersistence(record)).toBeInstanceOf(LibSecretPersistence);
  expect(await recordExists(record.cachePath)).toBe(true);
});

unixTest("an existing OS marker keeps its store and its contents", async () => {
  const { record, headless } = await withoutSecretService();
  await writeFile(record.cachePath, "{}", { mode: 0o600 });
  const store = await openOsSecurePersistence({ ...record, headless });
  expect(store).toBeInstanceOf(LibSecretPersistence);
  await expect(store.load()).rejects.toThrow("D-Bus");
  expect(await readFile(record.cachePath, "utf8")).toBe("{}");
});
