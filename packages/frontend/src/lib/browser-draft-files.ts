import type { DeviceFileStore } from "@openducktor/frontend-core/platform/device-file";
import { toBrowserFile } from "./local-attachment-files";

const STORE = "attachments";

const openDraftFiles = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("openducktor-drafts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });

async function transact<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDraftFiles();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("The browser canceled the draft file operation."));
    });
  } finally {
    db.close();
  }
}

export const browserDraftFiles: DeviceFileStore = {
  write: async (key, file) => {
    const bytes = new Uint8Array(await toBrowserFile(file).arrayBuffer());
    await transact("readwrite", (store) => store.put(bytes, key));
  },
  read: async (key, { name, mime }) => {
    const bytes: unknown = await transact("readonly", (store) => store.get(key));
    if (!(bytes instanceof Uint8Array)) throw new Error("The file is missing or damaged.");
    return new File([bytes.slice()], name, { type: mime ?? "" });
  },
  remove: async (key) => {
    await transact("readwrite", (store) => store.delete(key));
  },
};
