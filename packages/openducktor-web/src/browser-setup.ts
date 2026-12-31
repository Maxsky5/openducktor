import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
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

export function missingBrowserPackages(installed: Set<string>, needsDownload: boolean) {
  const required = needsDownload
    ? ["unzip", ...CHROME_FOR_TESTING_DEBIAN_PACKAGES]
    : CHROME_FOR_TESTING_DEBIAN_PACKAGES;
  return required.filter((name) => !installed.has(name) && !installed.has(name + "t64"));
}

export function browserPackageNames(missing: string[], available: Set<string>) {
  const names: string[] = [];
  for (const name of missing) {
    if (available.has(name + "t64")) names.push(name + "t64");
    else if (available.has(name)) names.push(name);
    else return null;
  }
  return names;
}

async function confirmApt(args: string[], question: string | null) {
  const command = process.getuid?.() === 0 ? "apt-get" : "sudo";
  const options = command === "sudo" ? ["apt-get", ...args] : args;
  console.log([command, ...options].join(" "));
  if (!question || !process.stdin.isTTY || !process.stdout.isTTY) return false;
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (!/^y(es)?$/i.test((await reader.question(question + " [y/N] ")).trim())) return false;
  } finally {
    reader.close();
  }
  const [code] = await once(spawn(command, options, { stdio: "inherit" }), "exit");
  if (code !== 0) throw new Error(`apt-get ${args[0]} failed. Check the apt output.`);
  return true;
}

async function prepareLinuxPackages(needsDownload: boolean) {
  const release = await readFile("/etc/os-release", "utf8");
  if (!/^ID=["']?(ubuntu|debian)["']?$/m.test(release)) return;
  const packages = await execute("dpkg-query", ["-W", "-f=${Package} ${db:Status-Status}\\n"], {
    maxBuffer: 8 * 1024 * 1024,
  });
  const installed = new Set(
    packages.stdout
      .split("\n")
      .filter((line) => line.endsWith(" installed"))
      .map((line) => line.slice(0, -10)),
  );
  const missing = missingBrowserPackages(installed, needsDownload);
  if (!missing.length) return;
  console.log("Missing browser dependencies", missing.join(", "));
  const updated = await confirmApt(["update"], "Refresh package lists?");
  const index = await execute("apt-cache", ["pkgnames"], { maxBuffer: 16 * 1024 * 1024 });
  const names = browserPackageNames(missing, new Set(index.stdout.split("\n")));
  if (!names) {
    console.warn(
      "The package lists do not contain all browser dependencies. Check your APT sources, update the lists and run browser setup again.",
    );
    return;
  }
  const args = ["install", "--no-install-recommends", ...names];
  await confirmApt(args, updated ? "Install these packages?" : null);
}

async function checkLinuxLibraries(executable: string) {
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
  if (process.platform === "linux") {
    const installed = await Effect.runPromise(installation.isInstalled);
    await prepareLinuxPackages(!installed);
  }
  await Effect.runPromise(
    installation.install((state) => {
      if (state.kind === "verifying") console.log("Checking the browser download.");
    }),
  );
  const executable = installation.executable;
  if (process.platform === "linux") await checkLinuxLibraries(executable);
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
