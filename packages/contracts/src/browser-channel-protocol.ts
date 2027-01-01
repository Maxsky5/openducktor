import { z } from "zod";
import {
  browserBoxSchema,
  browserFailureSchema,
  browserNodeRefSchema,
  browserTabIdSchema,
} from "./browser-tab-schemas";
import { withMaxUtf16Length } from "./string-schemas";

/** The largest encoded message, in bytes, in each direction. */
const BROWSER_CHANNEL_MAX_MESSAGE_BYTES = 256 * 1024;

const coordinateSchema = z.number();

const browserAnnotationAnchorSchema = z.strictObject({
  annotationId: z.string().min(1).max(128),
  /** The number that the page marker shows. */
  number: z.number().int().min(1),
  selectors: z
    .array(withMaxUtf16Length(z.string().min(1), 4_096))
    .min(1)
    .max(20),
});
export type BrowserAnnotationAnchor = z.infer<typeof browserAnnotationAnchorSchema>;

export const BROWSER_CHANNEL_MAX_ANCHORS = 200;
const browserClientMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("picker_hover"),
    tabId: browserTabIdSchema,
    x: coordinateSchema,
    y: coordinateSchema,
    /** The width of the page area in the pixels of `x` and `y`, which can differ from the page. */
    width: z.number().positive(),
  }),
  z.strictObject({
    type: z.literal("anchors"),
    tabId: browserTabIdSchema,
    anchors: z.array(browserAnnotationAnchorSchema).max(BROWSER_CHANNEL_MAX_ANCHORS),
  }),
  /** Scrolls the page to the first element of an anchor that the client sent. */
  z.strictObject({
    type: z.literal("reveal_anchor"),
    tabId: browserTabIdSchema,
    annotationId: browserAnnotationAnchorSchema.shape.annotationId,
  }),
]);
export type BrowserClientMessage = z.infer<typeof browserClientMessageSchema>;

const browserServerMessageSchema = z.discriminatedUnion("type", [
  /** The element at the point of a `picker_hover`, which names the same point and pixels. */
  z.strictObject({
    type: z.literal("picker_target"),
    tabId: browserTabIdSchema,
    x: coordinateSchema,
    y: coordinateSchema,
    target: z
      .strictObject({
        nodeRef: browserNodeRefSchema,
        box: browserBoxSchema,
        label: z.string().min(1),
      })
      .nullable(),
  }),
  z.strictObject({
    type: z.literal("anchor_boxes"),
    tabId: browserTabIdSchema,
    boxes: z.array(
      z.strictObject({
        annotationId: z.string().min(1),
        box: browserBoxSchema.nullable(),
      }),
    ),
  }),
  z.strictObject({
    type: z.literal("protocol_error"),
    tabId: browserTabIdSchema.optional(),
    failure: browserFailureSchema,
  }),
]);
export type BrowserServerMessage = z.infer<typeof browserServerMessageSchema>;

export type BrowserChannelMessage = BrowserClientMessage | BrowserServerMessage;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

/** Encodes one channel message as UTF-8 JSON. */
export const encodeBrowserChannelMessage = (message: BrowserChannelMessage): Uint8Array => {
  const bytes = utf8Encoder.encode(JSON.stringify(message));
  if (bytes.byteLength > BROWSER_CHANNEL_MAX_MESSAGE_BYTES) {
    throw new Error("Browser channel message exceeds the 256 KiB message limit.");
  }
  return bytes;
};

const decodeText = (bytes: Uint8Array): string => {
  if (bytes.byteLength > BROWSER_CHANNEL_MAX_MESSAGE_BYTES) {
    throw new Error("Browser channel message exceeds the 256 KiB message limit.");
  }
  return utf8Decoder.decode(bytes);
};

export const decodeBrowserClientMessage = (bytes: Uint8Array): BrowserClientMessage =>
  browserClientMessageSchema.parse(JSON.parse(decodeText(bytes)));

export const decodeBrowserServerMessage = (bytes: Uint8Array): BrowserServerMessage =>
  browserServerMessageSchema.parse(JSON.parse(decodeText(bytes)));

export const BROWSER_VIDEO_CAPABILITY = "browser.video.vp8.v1";

const modifiers = z.strictObject({
  ctrl: z.boolean(),
  alt: z.boolean(),
  shift: z.boolean(),
  meta: z.boolean(),
});
const point = { x: coordinateSchema, y: coordinateSchema, modifiers };
export const BROWSER_TEXT_LIMIT = 65_536;
export const BROWSER_TEXT_LIMIT_MESSAGE =
  "Select or paste less text. The limit is 65,536 UTF-16 units.";
const text = z.string().max(BROWSER_TEXT_LIMIT);
const id = z.int().nonnegative();
export const browserViewClientSchema = z.discriminatedUnion("type", [
  ...browserClientMessageSchema.options,
  z.strictObject({ type: z.literal("video"), codec: z.literal("vp8") }),
  z.strictObject({ type: z.literal("picture_shown"), pictureId: id }),
  z.strictObject({
    type: z.literal("page_area"),
    width: z.int().positive().max(3840),
    height: z.int().positive().max(2160),
    claim: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("pointer"),
    action: z.enum(["move", "down", "up"]),
    ...point,
    button: z.enum(["none", "left", "middle", "right"]),
    clickCount: z.int().nonnegative(),
    /** A mobile tap requests a focus result on release, on this view only. */
    tapId: id.optional(),
  }),
  z.strictObject({ type: z.literal("wheel"), ...point, deltaX: z.number(), deltaY: z.number() }),
  z.strictObject({
    type: z.literal("key"),
    action: z.enum(["down", "up"]),
    key: z.string().max(128),
    code: z.string().max(128),
    text: text.nullable(),
    repeat: z.boolean(),
    modifiers,
  }),
  z.strictObject({ type: z.literal("compose"), text, selectionStart: id, selectionEnd: id }),
  z.strictObject({ type: z.literal("insert_text"), text }),
  z.strictObject({ type: z.literal("copy"), requestId: id, cut: z.boolean() }),
  z.strictObject({ type: z.literal("cut_result"), requestId: id, written: z.boolean() }),
  z.strictObject({ type: z.literal("picker"), enabled: z.boolean() }),
]);
export type BrowserViewClientMessage = z.infer<typeof browserViewClientSchema>;
export const browserViewServerSchema = z.discriminatedUnion("type", [
  ...browserServerMessageSchema.options,
  z.strictObject({ type: z.literal("tap_result"), tapId: id, editable: z.boolean() }),
  z.strictObject({
    type: z.literal("picture"),
    codec: z.literal("vp8").optional(),
    pictureId: id,
    width: z.number().positive(),
    height: z.number().positive(),
  }),
  z.strictObject({
    type: z.literal("page_state"),
    cursor: z.string(),
    editable: z.boolean(),
    acceptsInput: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("copied"),
    requestId: id,
    text,
    cut: z.literal(true).optional(),
  }),
  z.strictObject({ type: z.literal("reveal"), box: browserBoxSchema }),
]);
export type BrowserViewServerMessage = z.infer<typeof browserViewServerSchema>;
