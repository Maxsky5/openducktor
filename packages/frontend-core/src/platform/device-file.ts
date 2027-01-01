import type { BrowserUpload } from "@openducktor/contracts";
/**
 * A file that the user picked on this device. Only the platform reads its bytes. It is not a host
 * path. Staging it on the host returns a host path.
 */
export type DeviceFileReference = {
  readonly name: string;
  /** The media type, or an empty string when the device does not know it. */
  readonly type: string;
  readonly size: number;
};

/** Copies a device file to the selected runner at submission. */
export type AttachmentStager = (
  file: DeviceFileReference,
  runnerId: string,
  browserUpload?: BrowserUpload,
) => Promise<string>;

type DeviceFileMetadata = { name: string; mime?: string | undefined };

/** The platform stores the bytes of a device file under a key scoped to one draft. */
export type DeviceFileStore = {
  write(key: string, file: DeviceFileReference): Promise<void>;
  read(key: string, metadata: DeviceFileMetadata): Promise<DeviceFileReference>;
  remove(key: string): Promise<void>;
};

export const deviceFileKey = (serverId: string, draftKey: string, id: string) =>
  JSON.stringify([serverId, draftKey, id]);

export function memoryDeviceFiles(): DeviceFileStore {
  const files = new Map<string, DeviceFileReference>();
  return {
    write: async (key, file) => {
      files.set(key, file);
    },
    read: async (key) => {
      const file = files.get(key);
      if (!file) throw new Error("The device file is missing.");
      return file;
    },
    remove: async (key) => {
      files.delete(key);
    },
  };
}
