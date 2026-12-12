import { queueAttachmentDirectory } from "../../../adapters/attachments/local-attachment-adapter";
import { createQueueAttachments } from "../../../adapters/attachments/queue-attachment-adapter";
import { createTaskAssetFileSafety } from "../../../adapters/task-assets/filesystem-task-asset-file-safety";
import type { LocalAttachmentPort } from "../../../ports/local-attachment-port";
import type { QueueAttachments } from "../../../ports/queue-attachment-port";
import type { OpenDucktorConfigDir } from "../../../config/openducktor-config-dir";

/**
 * The attachment files of the saved message queues, in `message-queue-attachments` of the config
 * root. The runner keeps them next to its staged files.
 */
export const createNodeQueueAttachments = (
  localAttachments: LocalAttachmentPort,
  configDir: OpenDucktorConfigDir,
): QueueAttachments => {
  const queueRoot = localAttachments.queueDirectory?.() ?? queueAttachmentDirectory(configDir.root);
  createTaskAssetFileSafety({
    configDir: queueRoot,
    configDirScope: configDir.scope,
  }).assertConfigDir();
  return createQueueAttachments(localAttachments, queueRoot);
};
