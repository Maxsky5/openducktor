import { LOCAL_ATTACHMENT_BYTE_LIMIT } from "@openducktor/contracts";
import type {
  DeviceFileStore,
  DeviceFileReference,
} from "@openducktor/frontend-core/platform/device-file";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { localFiles } from "./local-file-system";
import { pickedFileUri } from "./device-files";

const savedFile = async (key: string) =>
  (await digestStringAsync(CryptoDigestAlgorithm.SHA256, key)).toLowerCase();

// A workspace switch releases the old draft file. Its in-memory reference must stay readable.
const restored = new WeakMap<DeviceFileReference, string>();
export async function attachmentBase64(file: DeviceFileReference) {
  const content = restored.get(file);
  if (content !== undefined) return content;
  const uri = pickedFileUri(file);
  if (!uri) throw new Error(`Add "${file.name}" again. The device file is missing.`);
  return localFiles.readBase64(uri);
}
export function imageAttachmentUri(file: DeviceFileReference) {
  const content = restored.get(file);
  return content === undefined
    ? pickedFileUri(file)
    : `data:${file.type || "image/*"};base64,${content}`;
}

export const mobileDraftFiles: DeviceFileStore = {
  async write(key, file) {
    const digest = await savedFile(key);
    const uri = pickedFileUri(file);
    try {
      await localFiles.saveDraft(digest, uri, uri ? null : await attachmentBase64(file));
      if (localFiles.size(localFiles.draftUri(digest)) !== file.size)
        throw new Error("The file changed. Attach it again.");
    } catch (cause) {
      await localFiles.removeDraft(digest);
      throw cause;
    }
  },
  async read(key, { name, mime }) {
    const source = localFiles.draftUri(await savedFile(key));
    const size = localFiles.size(source);
    if (!size) throw new Error("The saved file is missing or empty.");
    if (size > LOCAL_ATTACHMENT_BYTE_LIMIT) throw new Error("A draft file cannot exceed 32 MiB.");
    const reference = { name, type: mime ?? "", size };
    restored.set(reference, await localFiles.readBase64(source));
    return reference;
  },
  async remove(key) {
    await localFiles.removeDraft(await savedFile(key));
  },
};
