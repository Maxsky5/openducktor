import type { AttachmentStager } from "@openducktor/frontend-core/platform/device-file";
import { loadEmbeddedRunnerId } from "@openducktor/frontend-core/queries/runners";
import type { HostClient } from "@openducktor/host-client";
import type { QueryClient } from "@tanstack/react-query";
import { pickedFileUri } from "./device-files";
import { localFiles } from "./local-file-system";

type StageLocalAttachmentInput = Parameters<HostClient["workspaceStageLocalAttachment"]>[0];

/**
 * Copies a picked device file to the embedded runner of the host and returns the host path of the copy. The demo client
 * keeps the bytes in memory on the device.
 */
export const createAttachmentStager =
  (
    client: Pick<HostClient, "workspaceStageLocalAttachment">,
    queryClient: QueryClient,
  ): AttachmentStager =>
  async (file) => {
    const uri = pickedFileUri(file);
    if (!uri) {
      throw new Error(`${file.name} is no longer available on this device. Attach the file again.`);
    }
    const base64Data = await localFiles.readBase64(uri);
    const input: StageLocalAttachmentInput = {
      runnerId: await loadEmbeddedRunnerId(queryClient),
      name: file.name,
      base64Data,
    };
    if (file.type) input.mime = file.type;
    const staged = await client.workspaceStageLocalAttachment(input);
    return staged.path;
  };

/** Reads a picked image for `task_asset_stage`, which takes the bytes inline. */
export const readPickedFileBase64 = async (
  file: Parameters<AttachmentStager>[0],
): Promise<string> => {
  const uri = pickedFileUri(file);
  if (!uri) {
    throw new Error(`${file.name} is no longer available on this device. Pick the image again.`);
  }
  return localFiles.readBase64(uri);
};
