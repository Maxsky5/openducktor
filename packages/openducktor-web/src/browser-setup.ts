import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename, dirname } from "node:path";
import { createInterface } from "node:readline/promises";
import { promisify } from "node:util";
import { Effect } from "effect";
import {
  chromeInstallation,
  launchChromeProcess,
  CHROME_FOR_TESTING_DEBIAN_PACKAGES,
} from "@openducktor/host/chrome-for-testing";

const execute = promisify(execFile);

export function missingBrowserPackages(installed: Set<string>, available: Set<string>) {
  return CHROME_FOR_TESTING_DEBIAN_PACKAGES.flatMap((name) => {
    const newer = name + "t64";
    if (installed.has(name) || installed.has(newer)) return [];
    return [available.has(newer) ? newer : name];
  });
}

async function prepareLinux(executable: string) {
  const release = await readFile("/etc/os-release", "utf8");
  if (/^ID=["']?(ubuntu|debian)["']?$/m.test(release)) {
    const packages = await execute("dpkg-query", ["-W", "-f=${Package} ${db:Status-Status}\\n"], {
      maxBuffer: 8 * 1024 * 1024,
    });
    const installed = new Set(
      packages.stdout
        .split("\n")
        .filter((line) => line.endsWith(" installed"))
        .map((line) => line.slice(0, -10)),
    );
    const index = await execute("apt-cache", ["pkgnames"], { maxBuffer: 16 * 1024 * 1024 });
    const missing = missingBrowserPackages(installed, new Set(index.stdout.split("\n")));
    if (missing.length) {
      const cmd = [...(process.getuid?.() === 0 ? [] : ["sudo"]), "apt-get", "install", ...missing];
      console.log("Missing packages", missing.join(", "));
      console.log(cmd.join(" "));
      if (process.stdin.isTTY && process.stdout.isTTY) {
        const reader = createInterface({ input: process.stdin, output: process.stdout });
        let confirmed = false;
        try {
          confirmed = /^y(es)?$/i.test(
            (await reader.question("Install these packages? [y/N] ")).trim(),
          );
        } finally {
          reader.close();
        }
        if (confirmed)
          await new Promise<void>((resolve, reject) => {
            const child = spawn(cmd[0]!, cmd.slice(1), { stdio: "inherit" });
            child.once("error", reject);
            child.once("exit", (code) =>
              code === 0
                ? resolve()
                : reject(new Error("Package installation failed. Check the apt output.")),
            );
          });
      }
    }
  }
  const libraries = await execute("ldd", [executable]);
  const missing = libraries.stdout.split("\n").filter((line) => line.includes("not found"));
  if (missing.length) console.warn("Install the missing libraries", missing.join("\n"));
  const font = await execute("fc-match", ["-f", "%{file}", "sans-serif"]).then(
    (result) => result.stdout,
    () => "",
  );
  if (!font)
    console.warn(
      "No system font detected. Install fontconfig and a sans-serif font such as Liberation Sans.",
    );
}

function sandboxAdvice(executable: string) {
  if (process.getuid?.() === 0)
    return "Run the runner as a non-root user. Give that user access to its config folder.";
  const folder = dirname(dirname(dirname(executable)));
  const pattern = join(
    folder.replace(/[\\*?{}[\]"@]/g, "\\$&"),
    "*",
    basename(dirname(executable)),
    "chrome",
  );
  return `In a container, allow unprivileged user namespaces for the runner. If AppArmor blocks this browser, ask the administrator to load this profile for this runner only. Keep the installation directory private.
abi <abi/4.0>,
include <tunables/global>
profile odt-browser "${pattern}" flags=(unconfined) {
  userns,
}`;
}

export async function setupBrowser(configRoot: string) {
  console.log("Runner folder", configRoot);
  const installation = chromeInstallation({
    configRoot,
    platform: process.platform,
    arch: process.arch,
  });
  if (!installation)
    throw new Error(`Chrome for Testing does not support ${process.platform} ${process.arch}.`);
  await Effect.runPromise(
    installation.install((state) => {
      if (state.kind === "verifying") console.log("Checking the browser download.");
    }),
  );
  const executable = installation.executable;
  if (process.platform === "linux") await prepareLinux(executable);
  const profileDirectory = await mkdtemp(join(tmpdir(), "odt-browser-setup-"));
  try {
    const result = await Effect.runPromise(
      Effect.result(
        launchChromeProcess({ executable, profileDirectory, platform: process.platform }),
      ),
    );
    if (result._tag === "Failure") {
      if (process.platform === "linux" && result.failure.message.includes("sandbox"))
        console.error(sandboxAdvice(executable));
      throw result.failure;
    }
    await Effect.runPromise(result.success.stop());
    console.log("Browser ready in", configRoot);
  } finally {
    await rm(profileDirectory, { recursive: true, force: true });
  }
}
