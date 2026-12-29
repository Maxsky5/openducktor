import path from "node:path";
import { fileURLToPath } from "node:url";
import { createOpenDucktorStartupSplashPlugin } from "@openducktor/frontend/startup-splash/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, searchForWorkspaceRoot } from "vite";
import { runElectronSync } from "./src/effect/electron-boundary.ts";
import {
  readPackageVersionEffect,
  resolveRendererDevPortEffect,
} from "./src/effect/electron-config.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const workspaceRoot = path.resolve(__dirname, "../..");
const packagesRoot = path.join(workspaceRoot, "packages");

export const resolveAppVersion = (
  env: NodeJS.ProcessEnv = process.env,
  packageJsonPath = path.resolve(workspaceRoot, "package.json"),
): string => {
  const versionOverride = env.ODT_APP_VERSION?.trim();
  return versionOverride || runElectronSync(readPackageVersionEffect(packageJsonPath));
};

const resolveRendererDevPort = (): number =>
  runElectronSync(resolveRendererDevPortEffect(process.env.ELECTRON_RENDERER_DEV_PORT));

export default defineConfig({
  base: "./",
  publicDir: path.join(packagesRoot, "frontend/public"),
  plugins: [createOpenDucktorStartupSplashPlugin(), react(), tailwindcss()],
  define: {
    "import.meta.env.VITE_ODT_APP_VERSION": JSON.stringify(resolveAppVersion()),
  },
  resolve: {
    dedupe: ["@tanstack/react-query", "react", "react-dom", "react-router"],
    alias: [
      {
        find: /^@openducktor\/frontend\/lib\/(.*)$/,
        replacement: path.join(packagesRoot, "frontend/src/lib/$1"),
      },
      {
        find: "@",
        replacement: path.resolve(__dirname, "../../packages/frontend/src"),
      },
    ],
  },
  // The app and the product scenes of its tour use two versions of lucide-react. The dependency
  // optimizer of the dev server finds a dependency by its name only, so it gives one version to
  // both. A nested entry for each package keeps the version of each importer.
  optimizeDeps: {
    exclude: ["lucide-react"],
    include: [
      "@openducktor/frontend > lucide-react",
      "@openducktor/frontend > @openducktor/product-scenes > lucide-react",
    ],
  },
  build: {
    chunkSizeWarningLimit: 500,
    reportCompressedSize: false,
  },
  clearScreen: false,
  server: {
    port: resolveRendererDevPort(),
    fs: {
      allow: [searchForWorkspaceRoot(__dirname)],
    },
    strictPort: true,
    warmup: {
      clientFiles: ["./src/renderer/main.tsx"],
    },
  },
});
