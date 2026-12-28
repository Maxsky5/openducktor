import { afterEach, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenCacheContext } from "@azure/msal-node";
import { createHeadlessSecrets, encryptedPath } from "./headless-secret-store";
import { openMsalCachePlugin, openOsSecurePersistence } from "./os-secure-store";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { force: true, recursive: true });
});
const fixture = async () => {
  const parent = await mkdtemp(join(tmpdir(), "odt-headless-"));
  directories.push(parent);
  const root = join(parent, "profile");
  await mkdir(root);
  const keyFile = join(parent, "key");
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
  const account = (accountName: string) => ({
    configDir: root,
    accountName,
    serviceName: "OpenDucktor Runner",
    providerLabel: "Runner",
    cachePath: join(root, accountName + ".cache"),
  });
  const saved = account("saved");
  const open = (file = keyFile) => createHeadlessSecrets(root, file, async () => [saved]);
  const headless = open();
  return { root, keyFile, parent, account, saved, headless, open };
};

const unixTest = test.skipIf(process.platform === "win32");
unixTest(
  "encrypts, reopens and replaces a credential with a unique, authenticated envelope",
  async () => {
    const { saved, headless, open, root } = await fixture();
    const store = await openOsSecurePersistence({ ...saved, headless });
    const hash = createHash("sha256")
      .update(JSON.stringify([saved.serviceName, saved.accountName]))
      .digest("hex");
    const file = join(root, "credentials", "headless", hash + ".json");
    await store.save("synthetic-value");
    const bytes = await readFile(file, "utf8");
    expect(bytes).not.toContain("synthetic-value");
    expect(JSON.parse(bytes)).toEqual({
      version: 1,
      nonce: expect.stringMatching(/^[\w-]{16}$/),
      ciphertext: expect.stringMatching(/^[\w-]+$/),
      tag: expect.stringMatching(/^[\w-]{22}$/),
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const reopened = await openOsSecurePersistence({ ...saved, headless: open() });
    expect(await reopened.load()).toBe("synthetic-value");
    await reopened.save("synthetic-value");
    expect(JSON.parse(await readFile(file, "utf8")).nonce).not.toEqual(JSON.parse(bytes).nonce);
    expect(await reopened.delete()).toBe(true);
    expect(await store.load()).toBeNull();
  },
);
unixTest(
  "requires the original private, external key even to add a different account",
  async () => {
    const { root, keyFile, open, parent, headless, account, saved } = await fixture();
    await headless.record(saved).save("original");
    const originalFile = encryptedPath(root, saved);
    const bytes = await readFile(originalFile);
    const unsafeKey = join(parent, "another-key");
    await writeFile(unsafeKey, randomBytes(32), { mode: 0o600 });
    const wrong = open(unsafeKey);
    await expect(wrong.validate()).rejects.toThrow("original key");
    await expect(wrong.record(account("other")).save("different")).rejects.toThrow("original key");
    await expect(wrong.record(saved).delete()).rejects.toThrow("original key");
    await expect(wrong.record(saved).save("changed")).rejects.toThrow("original key");
    await chmod(keyFile, 0o644);
    await expect(headless.record(saved).load()).rejects.toThrow("owner");
    await chmod(keyFile, 0o600);
    await copyFile(keyFile, join(root, "internal"));
    await symlink(keyFile, join(parent, "link"));
    for (const path of [join(parent, "missing"), join(root, "internal"), join(parent, "link")]) {
      await expect(open(path).validate()).rejects.toThrow("--secret-key-file");
    }
    expect(await readFile(originalFile)).toEqual(bytes);
    expect(await headless.record(saved).load()).toBe("original");
  },
);
unixTest(
  "fails closed on missing key, ambiguous store, tampering or account substitution",
  async () => {
    const { root, saved, account, headless } = await fixture();
    const source = encryptedPath(root, saved);
    const other = account("other");
    await headless.record(saved).save("protected");
    await expect(openOsSecurePersistence(saved)).rejects.toThrow("--secret-key-file");
    await copyFile(source, encryptedPath(root, other));
    await expect(headless.record(other).load()).rejects.toThrow("authenticate");
    await writeFile(source, "broken");
    await expect(headless.record(saved).save("replacement")).rejects.toThrow("authenticate");
    expect(await readFile(source, "utf8")).toBe("broken");
    await writeFile(saved.cachePath, "{}");
    await expect(openOsSecurePersistence({ ...saved, headless })).rejects.toThrow("Both");
  },
);

const access = (cacheHasChanged: boolean) => {
  let value = "";
  const context = new TokenCacheContext(
    {
      deserialize: (data: string) => {
        value = data;
      },
      serialize: () => value,
    },
    cacheHasChanged,
  );
  return {
    context,
    get: () => value,
    set: (data: string) => {
      value = data;
    },
  };
};

unixTest(
  "serializes the complete MSAL access across clients and writes only changed data",
  async () => {
    const { root, saved, headless } = await fixture();
    const record = { ...saved, headless };
    const first = await openMsalCachePlugin(record);
    const second = await openMsalCachePlugin(record);
    const edit = access(true);
    await first.beforeCacheAccess(edit.context);
    expect(edit.get()).toBe("{}");
    edit.set('{"one":1}');
    const read = access(false);
    const pending = second.beforeCacheAccess(read.context);
    await first.afterCacheAccess(edit.context);
    await pending;
    expect(read.get()).toBe('{"one":1}');
    const file = encryptedPath(root, record);
    const bytes = await readFile(file);
    read.set("discard");
    await second.afterCacheAccess(read.context);
    expect(await readFile(file)).toEqual(bytes);
    await writeFile(file, "bad");
    await expect(first.beforeCacheAccess(edit.context)).rejects.toThrow("authenticate");
    await first.afterCacheAccess(edit.context);
    await expect(second.beforeCacheAccess(read.context)).rejects.toThrow("authenticate");
    expect(await readFile(file, "utf8")).toBe("bad");
  },
);
