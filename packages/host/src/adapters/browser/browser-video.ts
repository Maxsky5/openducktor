import { spawn } from "node:child_process";
import { Effect } from "effect";
import { readImageDimensions } from "../../application/attachments/image-dimensions";
import { BROWSER_VIDEO_MAX_SIDE, type BrowserVideoPort } from "../../ports/browser-video-port";
import { videoExecutable } from "../../infrastructure/browser-video";

const failed = () =>
  new Error(
    "Cannot encode browser video. Install FFmpeg with libvpx on the runner and reopen the tab.",
  );

function start(executable: string, width: number, height: number) {
  const bitrate = Math.min(8000, Math.max(2000, Math.round((width * height) / 200)));
  // Multipart lengths let FFmpeg emit even the final still without reading a second JPEG.
  const child = spawn(
    executable,
    [
      "-nostdin",
      "-loglevel",
      "error",
      "-protocol_whitelist",
      "pipe",
      "-probesize",
      "32",
      "-analyzeduration",
      "1",
      "-fpsprobesize",
      "0",
      "-threads",
      "1",
      "-f",
      "mpjpeg",
      "-r",
      "60",
      "-i",
      "pipe:0",
      "-an",
      "-filter_threads",
      "1",
      "-vf",
      `scale=${width}:${height}`,
      "-pix_fmt",
      "yuv420p",
      "-c:v",
      "libvpx",
      // Negative speeds keep VP8 at a fixed effort instead of retuning it as runner load changes.
      "-speed",
      "-6",
      "-deadline",
      "realtime",
      "-lag-in-frames",
      "0",
      "-auto-alt-ref",
      "0",
      "-threads",
      "4",
      "-b:v",
      bitrate + "k",
      // Each viewer has its own reliable stream. Reconnects and resizes start with a key frame.
      "-g",
      "3600",
      "-fps_mode",
      "passthrough",
      "-f",
      "ivf",
      "-flush_packets",
      "1",
      "pipe:1",
    ],
    { stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
  );
  // The writer submits one capture at a time. IVF has a 32-byte file header and a
  // 12-byte prefix per frame. Only the VP8 payload travels over the relay.
  let offset = 32;
  let data: Buffer | undefined;
  let current: PromiseWithResolvers<Uint8Array> | undefined;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    child.kill("SIGKILL");
    current?.reject(failed());
  }
  child.once("error", close);
  child.once("exit", close);
  child.stdin.on("error", close);
  child.stdout.on("error", close);
  child.stdout.on("data", (chunk: Buffer) => {
    data = data ? Buffer.concat([data, chunk]) : chunk;
    if (data.length < offset + 12) return;
    const length = data.readUInt32LE(offset);
    if (!current || length === 0 || length > 16 * 1024 * 1024 || data.length > offset + 12 + length)
      return close();
    if (data.length !== offset + 12 + length) return;
    current.resolve(data.subarray(offset + 12));
    current = undefined;
    data = undefined;
    offset = 0;
  });
  child.stdin.write("--frame\r\n");
  return {
    width,
    height,
    close,
    async encode(bytes: Uint8Array) {
      if (closed) throw failed();
      current = Promise.withResolvers<Uint8Array>();
      const timer = setTimeout(close, 3000);
      child.stdin.write(`Content-Type: image/jpeg\r\nContent-Length: ${bytes.length}\r\n\r\n`);
      child.stdin.write(bytes);
      child.stdin.write("\r\n--frame\r\n");
      return current.promise.finally(() => clearTimeout(timer));
    },
  };
}

export const createBrowserVideo: BrowserVideoPort = () =>
  Effect.gen(function* () {
    const executable = videoExecutable();
    if (!executable) return yield* Effect.fail(failed());
    let encoder: ReturnType<typeof start> | undefined;
    yield* Effect.addFinalizer(() => Effect.sync(() => encoder?.close()));
    return (jpeg) =>
      Effect.tryPromise({
        try: () => {
          // Chromium can send a landscape capture after the CSS viewport has
          // switched to portrait. FFmpeg fixes the output size at the first frame.
          const size = readImageDimensions(jpeg);
          if (!size) throw failed();
          // A frame from the previous screencast can exceed the requested cap.
          const scale = Math.min(1, BROWSER_VIDEO_MAX_SIDE / Math.max(size.width, size.height));
          const width = Math.max(2, 2 * Math.round((size.width * scale) / 2));
          const height = Math.max(2, 2 * Math.round((size.height * scale) / 2));
          if (!encoder || width !== encoder.width || height !== encoder.height) {
            encoder?.close();
            encoder = start(executable, width, height);
          }
          return encoder.encode(jpeg);
        },
        catch: failed,
      });
  });
