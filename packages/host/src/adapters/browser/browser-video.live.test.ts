import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { Effect } from "effect";
import { detectBrowserVideo } from "./browser-video";

test.skipIf(process.env.ODT_TEST_BROWSER_VIDEO !== "1")(
  "VP8 switches to portrait when the capture catches up with the viewport",
  async () => {
    const jpeg = (width: number, height: number) =>
      execFileSync("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=size=${width}x${height}`,
        "-frames:v",
        "1",
        "-c:v",
        "mjpeg",
        "-f",
        "image2pipe",
        "pipe:1",
      ]);
    const landscape = jpeg(2560, 1600);
    const portrait = jpeg(822, 1260);
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const video = yield* detectBrowserVideo(process.env.PATH);
          if (!video) throw new Error("Missing FFmpeg VP8 support.");
          const encode = yield* video();
          const first = Buffer.from(yield* encode(landscape));
          expect(first.readUInt16LE(6) & 0x3fff).toBe(1280);
          expect(first.readUInt16LE(8) & 0x3fff).toBe(800);
          const delta = yield* encode(landscape);
          expect(delta[0]! & 1).toBe(1);
          const next = Buffer.from(yield* encode(portrait));
          expect(next[0]! & 1).toBe(0);
          expect(next.readUInt16LE(6) & 0x3fff).toBe(822);
          expect(next.readUInt16LE(8) & 0x3fff).toBe(1260);
        }),
      ),
    );
  },
  10000,
);
