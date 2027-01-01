import { createBrowserScroll } from "./shared/browser-scroll";
import { createBrowserKeyboard } from "./shared/browser-keyboard";
import "./shared/page-globals";
import { browserPageChannel, decodePicture, type PageCommand } from "../browser-messages";
import { clampBrowserPan } from "./shared/browser-geometry";
import {
  observePageSize,
  pageDocument,
  pageRoot,
  startPageChannel,
  decodePagePicture,
} from "./shared/page-runtime";

type Picture = Extract<PageCommand, { type: "picture" }>;

const root = pageRoot();
let area = root.getBoundingClientRect();
const canvas = pageDocument.createElement("canvas");
const context = canvas.getContext("bitmaprenderer", { alpha: false });
root.append(canvas);
let video = false;
let latest = 0;
let width = 0;
let height = 0;
let zoom = 1;
let left = 0;
let top = 0;
let startDistance = 0;
let startZoom = 1;
let focusY: number | undefined;
let drag = false;
let moving = false;
let last = { x: 0, y: 0 };
let timer: ReturnType<typeof setTimeout> | undefined;
const post = startPageChannel(browserPageChannel, {
  decodeBinary: decodePicture,
  onMessage(message) {
    if (message.type === "keyboard") {
      focusY = message.open ? last.y : undefined;
      return keyboard(message.open);
    }
    if (video !== (message.type === "video")) {
      video = message.type === "video";
      canvas.style.setProperty("display", video ? "none" : "block");
    }
    if (message.type === "video") {
      latest = 0;
      scroll.stop();
      width = message.width;
      height = message.height;
      pan();
      return;
    }
    latest = message.pictureId;
    void display(message).catch(failed);
  },
  onFailure: (message) => post({ type: "failed", message }),
});
const keyboard = createBrowserKeyboard(post);
const scroll = createBrowserScroll(post);
const failed = () => post({ type: "failed", message: "Cannot display the browser picture." });

async function display(message: Picture) {
  if (!context) throw new Error("Missing browser canvas.");
  // Schedule the paint during decode so a late decode does not cost another refresh.
  const [bitmap] = await Promise.all([
    decodePagePicture(message.jpeg),
    new Promise<number>((resolve) => requestAnimationFrame(resolve)),
  ]);
  // A replacement stream can send a picture while the old one decodes.
  if (latest !== message.pictureId) {
    bitmap.close();
    return;
  }
  if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
  if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
  context.transferFromImageBitmap(bitmap);
  if (width !== message.width || height !== message.height) {
    scroll.stop();
    width = message.width;
    height = message.height;
    pan();
  }
  post({ type: "picture_shown", pictureId: message.pictureId });
}

const pan = (reveal?: number) => {
  if (!width) return;
  ({ left, top } = clampBrowserPan(area, { width, height }, zoom, left, top, reveal));
  if (video) {
    post({
      type: "layout",
      left,
      top,
      width: area.width * zoom,
      height: (area.width * zoom * height) / width,
    });
    return;
  }
  canvas.style.setProperty("transform", `translate(${left}px,${top}px) scale(${zoom})`);
};
observePageSize(root, () => {
  area = root.getBoundingClientRect();
  pan(focusY);
  focusY = undefined;
});

// Keep the pinch anchor on the first finger even when the second finger moves.
const contacts = new Map<number, { clientX: number; clientY: number }>();
const moveEvent = "onpointerrawupdate" in globalThis ? "pointerrawupdate" : "pointermove";
for (const name of ["pointerdown", moveEvent, "pointerup", "pointercancel"] as const) {
  root.addEventListener(
    name,
    (event) => {
      if (name === "pointerdown") {
        event.preventDefault();
        if (!width || !area.width || contacts.size === 2) return;
      } else if (!contacts.has(event.pointerId)) return;
      if (name === "pointerup" || name === "pointercancel") contacts.delete(event.pointerId);
      else contacts.set(event.pointerId, event);
      const [a = event, b] = contacts.values();
      if (!width || !area.width) return;
      const x = a.clientX,
        y = a.clientY;
      const scale = width / (area.width * zoom);
      const xy = { x: (x - left) * scale, y: (y - top) * scale };
      if (b) {
        scroll.stop();
        clearTimeout(timer);
        moving = true;
        const distance = Math.hypot(x - b.clientX, y - b.clientY);
        if (name === "pointerdown") {
          startDistance = distance;
          startZoom = zoom;
          last = { x, y };
          return;
        }
        const next = Math.max(1, Math.min(5, (startZoom * distance) / Math.max(startDistance, 1)));
        left = x - ((last.x - left) * next) / zoom;
        top = y - ((last.y - top) * next) / zoom;
        zoom = next;
        pan();
      } else if (name === "pointerdown") {
        moving = scroll.begin(event.timeStamp);
        timer = setTimeout(() => {
          drag = true;
          post({ type: "touch", action: "down", ...xy });
        }, 350);
      } else if (name === moveEvent) {
        const dx = last.x - x,
          dy = last.y - y;
        if (!moving && Math.hypot(dx, dy) < 4) return;
        moving = true;
        clearTimeout(timer);
        if (drag) post({ type: "touch", action: "move", ...xy });
        else if (zoom > 1) {
          left -= dx;
          top -= dy;
          pan();
        } else {
          scroll.move(xy, dx, dy, scale, event.timeStamp);
        }
      } else {
        clearTimeout(timer);
        if (drag) post({ type: "touch", action: "up", ...xy });
        else if (!moving && name === "pointerup") post({ type: "touch", action: "tap", ...xy });
        else if (name === "pointerup" && !contacts.size) scroll.release(xy, scale, event.timeStamp);
        drag = false;
      }
      last = { x, y };
    },
    { capture: true, passive: name !== "pointerdown" },
  );
}
