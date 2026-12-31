import type { AttachmentStager } from "@openducktor/frontend-core/platform/device-file";
import { attachmentBase64 } from "./draft-files";
import type { HostClient } from "@openducktor/host-client";
import { pickedFileUri } from "./device-files";
import { localFiles } from "./local-file-system";

type StageLocalAttachmentInput = Parameters<HostClient["workspaceStageLocalAttachment"]>[0];

/** Copy a device file to the selected runner only when the user submits it. */
export const createAttachmentStager =
  (client: Pick<HostClient, "workspaceStageLocalAttachment">): AttachmentStager =>
  async (file, runnerId, browserUpload) => {
    const base64Data = await attachmentBase64(file);
    const input: StageLocalAttachmentInput = {
      runnerId,
      ...(browserUpload && { browserUpload }),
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
