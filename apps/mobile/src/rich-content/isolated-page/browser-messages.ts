import { z } from "zod";
import { definePageChannel } from "./page-channel";
const inbound = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("video"),
    width: z.number().positive(),
    height: z.number().positive(),
  }),
  z.strictObject({ type: z.literal("keyboard"), open: z.boolean() }),
  z.strictObject({
    type: z.literal("picture"),
    jpeg: z.union([z.string(), z.instanceof(Uint8Array)]),
    pictureId: z.int(),
    width: z.number(),
    height: z.number(),
  }),
]);
export type PageCommand = z.infer<typeof inbound>;
const outbound = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("layout"),
    left: z.number(),
    top: z.number(),
    width: z.number(),
    height: z.number(),
  }),
  z.strictObject({ type: z.literal("focus"), active: z.boolean() }),
  z.strictObject({ type: z.literal("insert_text"), text: z.string() }),
  z.strictObject({ type: z.literal("key"), key: z.enum(["Backspace", "Enter"]) }),
  z.strictObject({ type: z.literal("picture_shown"), pictureId: z.int() }),
  z.strictObject({
    type: z.literal("touch"),
    action: z.enum(["down", "up", "move", "tap"]),
    x: z.number(),
    y: z.number(),
  }),
  z.strictObject({
    type: z.literal("scroll"),
    x: z.number(),
    y: z.number(),
    deltaX: z.number(),
    deltaY: z.number(),
  }),
  z.strictObject({ type: z.literal("failed"), message: z.string() }),
]);
export type PageEvent = z.infer<typeof outbound>;
export const browserPageChannel = definePageChannel(inbound, outbound);

// Android transfers a 12-byte big-endian header and the JPEG in one WebMessage.
export function encodePicture(pictureId: number, width: number, height: number, jpeg: Uint8Array) {
  const bytes = new Uint8Array(12 + jpeg.length);
  const fields = new DataView(bytes.buffer);
  fields.setUint32(0, pictureId);
  fields.setUint32(4, width);
  fields.setUint32(8, height);
  bytes.set(jpeg, 12);
  return bytes;
}
export function decodePicture(data: ArrayBuffer): PageCommand {
  const fields = new DataView(data);
  return inbound.parse({
    type: "picture",
    pictureId: fields.getUint32(0),
    width: fields.getUint32(4),
    height: fields.getUint32(8),
    jpeg: new Uint8Array(data, 12),
  });
}
