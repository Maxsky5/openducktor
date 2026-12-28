import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { lockAccount } from "../local-ipc/operation-guard";

export type SecureAccount = { serviceName: string; accountName: string };
const aadOf = ({ serviceName, accountName }: SecureAccount) =>
  Buffer.from(JSON.stringify([serviceName, accountName]));
export const encryptedId = (account: SecureAccount) =>
  createHash("sha256").update(aadOf(account)).digest("hex");
export const encryptedPath = (root: string, account: SecureAccount) =>
  path.join(root, "credentials", "headless", encryptedId(account) + ".json");
const recovery =
  "Restore the original key file and matching encrypted records. OpenDucktor will not replace them.";
const invalid = () => new Error("Cannot authenticate the headless credential. " + recovery);
const missing = (cause: unknown) =>
  cause instanceof Error && "code" in cause && cause.code === "ENOENT";

export const recordExists = async (file: string) => {
  try {
    await lstat(file);
    return true;
  } catch (cause) {
    if (missing(cause)) return false;
    throw new Error(
      "Cannot check credential storage. Check directory access and restore the original permissions.",
    );
  }
};

const ownerOnly = (stat: { uid: number; mode: number }) =>
  stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0;
const privateBytes = async (file: string) => {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !ownerOnly(stat) || stat.nlink !== 1) throw invalid();
    return await handle.readFile();
  } finally {
    await handle.close();
  }
};

const readHeadlessKey = async (root: string, keyFile: string) => {
  try {
    const realRoot = await realpath(root);
    const file = await realpath(keyFile);
    const relative = path.relative(realRoot, file);
    if (!path.isAbsolute(relative) && !relative.startsWith(".." + path.sep) && relative !== "..")
      throw invalid();
    const key = await privateBytes(keyFile);
    if (key.length !== 32) throw invalid();
    return key;
  } catch {
    throw new Error(
      "Use --secret-key-file with the original 32-byte regular file outside the config directory. Only its owner may access it. " +
        recovery,
    );
  }
};

const encoded = (length?: number) =>
  z
    .string()
    .regex(/^[A-Za-z0-9_-]*$/)
    .refine((value) => Buffer.from(value, "base64url").toString("base64url") === value)
    .transform((value) => Buffer.from(value, "base64url"))
    .refine((bytes) => length === undefined || bytes.length === length);
const envelope = z.strictObject({
  version: z.literal(1),
  nonce: encoded(12),
  ciphertext: encoded(),
  tag: encoded(16),
});

const decrypt = async (root: string, key: Buffer, account: SecureAccount) => {
  const file = encryptedPath(root, account);
  if (!(await recordExists(file))) return null;
  try {
    const data = envelope.parse(JSON.parse((await privateBytes(file)).toString("utf8")));
    const decipher = createDecipheriv("aes-256-gcm", key, data.nonce, { authTagLength: 16 });
    decipher.setAAD(aadOf(account));
    decipher.setAuthTag(data.tag);
    const bytes = Buffer.concat([decipher.update(data.ciphertext), decipher.final()]);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw invalid();
  }
};

const encrypt = async (root: string, key: Buffer, account: SecureAccount, contents: string) => {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(aadOf(account));
  const ciphertext = Buffer.concat([cipher.update(contents, "utf8"), cipher.final()]);
  const json = JSON.stringify({
    version: 1,
    nonce: nonce.toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
  });
  const file = encryptedPath(root, account);
  const temp = path.join(path.dirname(file), "." + randomUUID() + ".tmp");
  const handle = await open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(json);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  } catch {
    await unlink(temp);
    throw new Error(
      "Could not save an encrypted credential. Check storage access and available disk space.",
    );
  }
};

export const createHeadlessSecrets = (
  root: string,
  keyFile: string,
  knownAccounts: () => Promise<readonly SecureAccount[]>,
) => {
  const directory = path.join(root, "credentials", "headless");
  const seen = new Map<string, SecureAccount>();
  const remember = (account: SecureAccount) => seen.set(encryptedId(account) + ".json", account);
  const ensureDirectory = async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory);
    if (
      !info.isDirectory() ||
      !ownerOnly(info) ||
      (await realpath(directory)) !== path.join(await realpath(root), "credentials", "headless")
    )
      throw new Error(
        "The encrypted store must be a private directory under the config root. " + recovery,
      );
  };
  const verifyExisting = async (key: Buffer) => {
    const files = (await readdir(directory)).filter((name) => name.endsWith(".json"));
    if (!files.length) return;
    if (!files.some((name) => seen.has(name)))
      for (const entry of await knownAccounts()) remember(entry);
    const name = files.find((name) => seen.has(name));
    const witness = name ? seen.get(name) : undefined;
    if (!witness || (await decrypt(root, key, witness)) === null) throw invalid();
  };
  const validate = async () => {
    const key = await readHeadlessKey(root, keyFile);
    await ensureDirectory();
    await verifyExisting(key);
  };
  const record = (account: SecureAccount & { cachePath: string }) => {
    remember(account);
    const pathOfRecord = encryptedPath(root, account);
    const read = async () => {
      await ensureDirectory();
      if (await recordExists(account.cachePath))
        throw new Error(
          "An OS credential exists for this account. Resolve the storage conflict before continuing.",
        );
      const key = await readHeadlessKey(root, keyFile);
      return { key, payload: await decrypt(root, key, account) };
    };
    const change = async (contents: string | null) => {
      // Serialize the first write across accounts so two hosts cannot initialize a root with different keys.
      const release = await lockAccount(root, "headless");
      try {
        const { key, payload } = await read();
        if (contents === null) {
          if (payload === null) return false;
          await unlink(pathOfRecord);
        } else {
          if (payload === null) await verifyExisting(key);
          await encrypt(root, key, account, contents);
        }
        return true;
      } finally {
        await release();
      }
    };
    return {
      load: async () => (await read()).payload,
      save: async (contents: string) => {
        await change(contents);
      },
      delete: () => change(null),
    };
  };
  return { root, record, validate };
};
export type HeadlessSecrets = ReturnType<typeof createHeadlessSecrets>;
