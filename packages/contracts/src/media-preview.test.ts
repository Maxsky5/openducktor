import { expect, test } from "bun:test";
import { mediaPreviewUrl } from "./media-preview";

test("media preview URL joins the host endpoint and the stream ID", () => {
  const streamId = "6f1c1f0e-5b7a-4f43-9d39-3f0f4d8e2a10";
  expect(mediaPreviewUrl("http://192.168.1.4:4310", streamId)).toBe(
    `http://192.168.1.4:4310/media-preview/${streamId}`,
  );
  expect(mediaPreviewUrl("https://host.example/odt/", streamId)).toBe(
    `https://host.example/odt/media-preview/${streamId}`,
  );
});
