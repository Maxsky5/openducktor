import { mediaPreviewUrl } from "@openducktor/contracts";
import {
  downloadStatusReason,
  FILE_DOWNLOAD_UPDATE_REASON,
  type FileActionTarget,
  MISSING_DOWNLOAD_LINK,
  REMOTE_LOCAL_DOWNLOAD_REASON,
} from "@openducktor/frontend-core/files/file-actions";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { ClientFeedback } from "@openducktor/frontend-core/platform/client-feedback";
import {
  type ChatLinkedFile,
  chatLinkedFilePaths,
} from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import type { ActionMenuItem } from "@/ui/action-menu";
import type { HostClient } from "@openducktor/host-client";
import type { RemoteTransport } from "@openducktor/host-client/remote";
import type { PartFile } from "@/platform/resource-files";
import { formatFileSize } from "./file-tree-model";

export type FileMenuAction = "share" | "copy-name" | "copy-relative" | "copy-full";

/** Why Share file is off for this file, or null when it can run. */
const shareDisabledReason = (file: ChatLinkedFile, canDownload: boolean): string | null => {
  if (!canDownload) return FILE_DOWNLOAD_UPDATE_REASON;
  if (file.access === "local") return REMOTE_LOCAL_DOWNLOAD_REASON;
  return null;
};

/**
 * The file menu of the phone. The host is remote, so the menu has no open, reveal, or default app
 * actions. A disabled Share file shows its reason under its title.
 */
export const fileMenuItems = (
  file: ChatLinkedFile,
  canDownload: boolean,
): ActionMenuItem<FileMenuAction>[] => {
  const reason = shareDisabledReason(file, canDownload);
  return [
    {
      id: "share",
      title: "Share file",
      icon: "share",
      command: true,
      disabled: reason !== null,
      detail: reason ?? undefined,
    },
    { id: "copy-name", title: "Copy file name", icon: "copy" },
    // A file outside the working directory has no relative path, as on the desktop.
    ...(file.access === "local"
      ? []
      : [{ id: "copy-relative" as const, title: "Copy relative path", icon: "copy" as const }]),
    { id: "copy-full", title: "Copy full path", icon: "copy" },
  ];
};

/**
 * Writes the answer of a stream URL into a device file, through the HTTP transport of the app. The
 * transport never follows a redirect and sends no `Origin`, so the host treats it as a native
 * client. A status outside 2xx writes no file and fails with its reason.
 */
export const downloadToPartFile =
  (request: RemoteTransport["request"], createPartFile: (fileName: string) => PartFile) =>
  async (url: string, fileName: string): Promise<string> => {
    const response = await request("GET", url, {}, new AbortController().signal);
    const chunks = response.body[Symbol.asyncIterator]();
    if (response.status < 200 || response.status > 299) {
      await chunks.return?.();
      throw new Error(downloadStatusReason(response.status));
    }
    const file = createPartFile(fileName);
    const writer = file.openWriter();
    try {
      for (let next = await chunks.next(); !next.done; next = await chunks.next()) {
        // Each chunk goes after the one before, so the writes stay in order.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        await writer.write(next.value);
      }
    } finally {
      writer.close();
    }
    return file.uri;
  };

export type ShareHostFileDependencies = {
  host: Pick<HostClient, "filesystemPrepareFileDownload">;
  /** The address of the connected host. */
  endpoint: string;
  /** Writes the answer of `url` into a device file named `fileName`, and gives its URI. */
  download: (url: string, fileName: string) => Promise<string>;
  /** Opens the share sheet. False when the device cannot share files. */
  share: (uri: string, title: string) => Promise<boolean>;
  feedback: ClientFeedback;
};

/**
 * Copies a host file to the device and opens the share sheet, from which the user saves or sends
 * it. One notice shows until the download ends. A failure shows its reason, and the user can pick
 * Share file again. A closed share sheet does nothing more.
 */
export const shareHostFile = async (
  target: FileActionTarget,
  { host, endpoint, download, share, feedback }: ShareHostFileDependencies,
): Promise<void> => {
  const { fileName, fullPath } = chatLinkedFilePaths(target.file);
  const id = `file-share:${target.runnerId}:${fullPath}`;
  feedback.show("info", `Downloading ${fileName}`, { id, duration: Infinity });
  try {
    const prepared = await host.filesystemPrepareFileDownload({
      runnerId: target.runnerId,
      rootPath: target.file.rootPath,
      relativePath: target.file.relativePath,
      scope: target.scope,
    });
    if (!prepared.streamId) throw new Error(MISSING_DOWNLOAD_LINK);
    feedback.show("info", `Downloading ${fileName}`, {
      id,
      duration: Infinity,
      description: formatFileSize(prepared.size),
    });
    const uri = await download(mediaPreviewUrl(endpoint, prepared.streamId), fileName);
    feedback.dismiss(id);
    if (!(await share(uri, fileName))) {
      feedback.show("warning", "Sharing is not available on this device.");
    }
  } catch (cause) {
    feedback.show("error", `${fileName} was not shared.`, { id, description: errorMessage(cause) });
  }
};
