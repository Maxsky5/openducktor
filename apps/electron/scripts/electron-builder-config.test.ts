import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { z } from "zod";

const builderConfigSchema = z.object({
  mac: z.object({ signIgnore: z.array(z.string()) }),
});

const readSignIgnore = async (): Promise<RegExp[]> => {
  const source = await readFile(new URL("../electron-builder.yml", import.meta.url), "utf8");
  return builderConfigSchema
    .parse(parse(source))
    .mac.signIgnore.map((pattern) => new RegExp(pattern));
};

const app = "/release/mac-arm64/OpenDucktor.app/Contents";

describe("macOS signing filter", () => {
  it("skips data files and signs every code file", async () => {
    const signIgnore = await readSignIgnore();
    const isIgnored = (path: string) => signIgnore.some((pattern) => pattern.test(path));

    const dataFiles = [
      `${app}/Frameworks/Electron Framework.framework/Resources/en.lproj/locale.pak`,
      `${app}/Frameworks/Electron Framework.framework/Resources/v8_context_snapshot.arm64.bin`,
      `${app}/Frameworks/Electron Framework.framework/Resources/icudtl.dat`,
      `${app}/Resources/app.asar`,
      `${app}/Resources/icon.icns`,
      `${app}/Resources/icon.png`,
      `${app}/Resources/MainMenu.nib`,
    ];
    const codeFiles = [
      `${app}/MacOS/OpenDucktor`,
      `${app}/Resources/bin/openducktor-mcp`,
      `${app}/Resources/app.asar.unpacked/node_modules/keytar/build/Release/keytar.node`,
      `${app}/Frameworks/Electron Framework.framework/Libraries/libffmpeg.dylib`,
      `${app}/Frameworks/Electron Framework.framework`,
      `${app}/Frameworks/OpenDucktor Helper (Renderer).app`,
    ];

    expect(dataFiles.filter((path) => !isIgnored(path))).toEqual([]);
    expect(codeFiles.filter(isIgnored)).toEqual([]);
  });
});
