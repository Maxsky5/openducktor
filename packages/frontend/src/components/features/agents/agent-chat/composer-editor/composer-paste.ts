import { classifyAttachment } from "@openducktor/frontend-core/drafts/agent-chat-attachments";

const isImageFile = (file: File, mime?: string): boolean =>
  classifyAttachment({ name: file.name, mime: mime || file.type }) === "image";

/** The images of a paste. Some browsers give them only as items, and others only as files. */
export const readPastedImages = (clipboardData: DataTransfer): File[] => {
  const itemFiles = Array.from(clipboardData.items).flatMap((item) => {
    const file = item.getAsFile();
    return file && isImageFile(file, item.type) ? [file] : [];
  });
  return itemFiles.length > 0
    ? itemFiles
    : Array.from(clipboardData.files).filter((file) => isImageFile(file));
};
