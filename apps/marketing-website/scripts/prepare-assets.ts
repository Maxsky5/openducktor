import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const publicDir = new URL("../public/", import.meta.url);

export async function prepareAssets(): Promise<void> {
  // This directory contains only generated assets. Remove retired output on every build.
  await rm(publicDir, { recursive: true, force: true });
  await mkdir(publicDir, { recursive: true });
  await Promise.all(
    [
      "space-grotesk-license.txt",
      "ibm-plex-mono-license.txt",
      "favicon.svg",
      "lucide-license.txt",
    ].map((name) =>
      copyFile(new URL(`../artwork/${name}`, import.meta.url), new URL(name, publicDir)),
    ),
  );
  const og = await readFile(new URL("../artwork/open-graph.svg", import.meta.url));
  await sharp(og)
    .png()
    .toFile(fileURLToPath(new URL("open-graph.png", publicDir)));
}
