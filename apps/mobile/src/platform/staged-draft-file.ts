import { encodeBase64 } from "@openducktor/frontend-core/lib/base64";
import type { DeviceFileReference } from "@openducktor/frontend-core/platform/device-file";
export const restored = new WeakMap<DeviceFileReference, string>();
export function stagedDraftFile(
  bytes: Uint8Array,
  name: string,
  type: string,
): DeviceFileReference {
  const file = { name, type, size: bytes.byteLength };
  restored.set(file, encodeBase64(bytes));
  return file;
}
