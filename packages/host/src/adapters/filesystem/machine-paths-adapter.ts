import { createHash } from "node:crypto";
import path from "node:path";
import { resolveUserPath } from "../../config/openducktor-config-dir";
import type { MachinePathsPort } from "../../ports/machine-paths-port";

/** The paths of the machine of a runner. Its worktree folders are below its config root. */
export const createMachinePaths = (baseDir: string): MachinePathsPort => ({
  defaultWorktreeBasePath(workspaceId) {
    return path.join(baseDir, "worktrees", workspaceId.trim());
  },
  defaultRepoWorktreeBasePath(repoPath) {
    return path.join(baseDir, "worktrees", repoId(repoPath.trim()));
  },
  resolveConfiguredPath(rawPath) {
    return resolveUserPath(rawPath);
  },
  join(...paths) {
    return path.join(...paths);
  },
});

const sanitizeRepoSlug = (input: string): string => {
  let slug = "";
  let lastDash = false;

  for (const character of input) {
    const lower = character.toLowerCase();
    if (/^[a-z0-9]$/.test(lower)) {
      slug += lower;
      lastDash = false;
      continue;
    }

    if (!lastDash) {
      slug += "-";
      lastDash = true;
    }
  }

  const trimmed = slug.replace(/^-+|-+$/g, "");
  return trimmed.length > 0 ? trimmed : "repo";
};

const repoId = (repoPath: string): string => {
  const absolute = path.isAbsolute(repoPath) ? repoPath : path.resolve(repoPath);
  const slug = sanitizeRepoSlug(path.basename(absolute) || "repo");
  const hash = createHash("sha256").update(absolute).digest("hex").slice(0, 8);
  return `${slug}-${hash}`;
};
