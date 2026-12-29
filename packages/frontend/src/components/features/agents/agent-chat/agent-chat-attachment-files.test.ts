import { describe, expect, test } from "bun:test";
import { buildComposerAttachmentFromFile } from "./agent-chat-attachment-files";

describe("agent-chat-attachment-files", () => {
  test("normalizes unnamed browser files to a usable attachment filename", () => {
    const file = new File(["image"], "", { type: "image/png" });

    const attachment = buildComposerAttachmentFromFile(file);

    expect(attachment).toMatchObject({
      name: "pasted-image.png",
      kind: "image",
      mime: "image/png",
    });
    expect(attachment?.file).toBeInstanceOf(File);
    expect(attachment?.file?.name).toBe("pasted-image.png");
  });
});
