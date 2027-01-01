import type { FileActionTarget } from "@openducktor/frontend-core/files/file-actions";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { useFileDownloadSupport } from "@openducktor/frontend-core/files/use-file-download-support";
import { chatLinkedFilePaths } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import type { ReactElement } from "react";
import { useFeedbackStore } from "@/app-shell/app-services";
import { useDemoNotice } from "@/features/demo/use-demo-notice";
import { useActiveSession } from "@/host-session/active-session-context";
import { createDeviceRemoteTransport } from "@/platform/remote-transport";
import { useResourceFiles } from "@/platform/resource-files-context";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { shareDeviceFile } from "@/rich-content/images/use-image-actions";
import { ActionMenu } from "@/ui/action-menu";
import { IconButton, type IconButtonProps } from "@/ui/icon-button";
import {
  type FileMenuAction,
  fileMenuItems,
  downloadToPartFile,
  shareHostFile,
} from "./file-actions";

/** The items of the file menu and the action of each one. */
export const useFileMenu = (target: FileActionTarget) => {
  const session = useActiveSession();
  const host = useHostClient();
  const files = useResourceFiles();
  const { feedback } = useFeedbackStore();
  const notice = useDemoNotice();
  const { copyText } = useClipboardCopy();
  const canDownload = useFileDownloadSupport();
  const paths = chatLinkedFilePaths(target.file);
  const select = (action: FileMenuAction): void => {
    switch (action) {
      case "share":
        if (session.kind === "demo") {
          notice("The demo files are sample data. Connect a host to share its files.");
          return;
        }
        void shareHostFile(target, {
          host,
          endpoint: session.host.endpoint,
          download: async (url, fileName) => {
            const uri = await downloadToPartFile(createDeviceRemoteTransport().request, files)(
              url,
              fileName,
            );
            files.replaceSharedCopy(uri);
            return uri;
          },
          share: shareDeviceFile,
          feedback,
        });
        return;
      case "copy-name":
        void copyText(paths.fileName, {
          copied: "File name copied",
          failed: "The file name was not copied.",
        });
        return;
      case "copy-relative":
        if (paths.relativePath === null) return;
        void copyText(paths.relativePath, {
          copied: "Relative path copied",
          failed: "The relative path was not copied.",
        });
        return;
      case "copy-full":
        void copyText(paths.fullPath, {
          copied: "Path copied",
          failed: "The path was not copied.",
        });
        return;
    }
  };
  const items = fileMenuItems(paths, canDownload(target.file.access));
  return { title: paths.fileName, items, select };
};

/** The More control of a file view, which opens the file menu. */
export function FileMenuButton({
  target,
  size,
  color,
}: {
  target: FileActionTarget;
} & Pick<IconButtonProps, "size" | "color">): ReactElement {
  const { title, items, select } = useFileMenu(target);
  return (
    <ActionMenu title={title} items={items} onSelect={select}>
      <IconButton
        icon="more"
        size={size}
        color={color}
        accessibilityLabel="More"
        onPress={() => {}}
      />
    </ActionMenu>
  );
}
