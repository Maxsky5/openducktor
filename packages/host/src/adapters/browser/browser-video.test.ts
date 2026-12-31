import { expect, test } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { writeFakeRuntimeCommand } from "../../test-support/fake-runtime-command";
import { detectBrowserVideo } from "./browser-video";

test.skipIf(process.platform === "win32")(
  "an executable FFmpeg without a VP8 encoder does not enable video",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "odt-ffmpeg-"));
    try {
      await writeFile(
        join(directory, "no-vp8.cjs"),
        'process.stderr.write("Unknown encoder libvpx");process.exitCode=1;',
      );
      await writeFakeRuntimeCommand(directory, "ffmpeg", "no-vp8.cjs");
      expect(await Effect.runPromise(detectBrowserVideo(directory))).toBeUndefined();
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  },
);
