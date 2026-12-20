import { mediaPreviewUrl } from "@openducktor/contracts";
import {
  downloadStatusReason,
  FILE_DOWNLOAD_UPDATE_REASON,
  type FileActionTarget,
  MISSING_DOWNLOAD_LINK,
} from "@openducktor/frontend-core/files/file-actions";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { ClientFeedback } from "@openducktor/frontend-core/platform/client-feedback";
import { chatLinkedFilePaths } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import type { ActionMenuItem } from "@/ui/action-menu";
import type { HostClient } from "@openducktor/host-client";
import type { RemoteTransport } from "@openducktor/host-client/remote";
import type { PartFile } from "@/platform/resource-files";
import { formatFileSize } from "./file-tree-model";

export type FileMenuAction = "share" | "copy-name" | "copy-relative" | "copy-full";

/**
 * The file menu of the phone. The host is remote, so the menu has no open, reveal, or default app
 * actions. The phone opens only files of the working directory, so each file has a relative path.
 * A disabled Share file shows its reason under its title.
 */
export const fileMenuItems = (canDownload: boolean): ActionMenuItem<FileMenuAction>[] => {
  const reason = canDownload ? null : FILE_DOWNLOAD_UPDATE_REASON;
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
    { id: "copy-relative", title: "Copy relative path", icon: "copy" },
    { id: "copy-full", title: "Copy full path", icon: "copy" },
  ];
};

/**
 * Writes the answer of a stream URL into a device file, through the HTTP transport of the app. The
 * transport never follows a redirect and sends no `Origin`, so the host treats it as a native
 * client. A status outside 2xx writes no file and fails with its reason. A failed write keeps no
 * partial file.
 */
export const downloadToPartFile =
  (
    request: RemoteTransport["request"],
    files: { createPartFile: (fileName: string) => PartFile; remove: (uri: string) => void },
  ) =>
  async (url: string, fileName: string): Promise<string> => {
    const response = await request("GET", url, {}, new AbortController().signal);
    const chunks = response.body[Symbol.asyncIterator]();
    if (response.status < 200 || response.status > 299) {
      await chunks.return?.();
      throw new Error(downloadStatusReason(response.status));
    }
    let file: PartFile | null = null;
    try {
      file = files.createPartFile(fileName);
      for (let next = await chunks.next(); !next.done; next = await chunks.next()) {
        // Each chunk appends after the one before, so the writes stay in order.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        await file.appendBytes(next.value);
      }
      return file.uri;
    } catch (cause) {
      // A failed write, such as on a full disk, closes the answer and drops the partial file.
      await chunks.return?.();
      if (file) files.remove(file.uri);
      throw cause;
    }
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
