import { createHash } from "node:crypto";
import path from "node:path";
import { resolveUserPath } from "../../config/openducktor-config-dir";
import type { MachinePathsPort } from "../../ports/machine-paths-port";

/** The paths of the machine of a runner. Its worktree folders are below its config root. */
export const createMachinePaths = (baseDir: string): MachinePathsPort => ({
  dataFolder() {
    return baseDir;
  },
  sessionFoldersRoot() {
    return path.join(baseDir, "session-folders");
  },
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

// The slug names durable worktree folders, so its result must not change.
const sanitizeRepoSlug = (input: string): string =>
  Array.from(input, (character) => {
    const lower = character.toLowerCase();
    return /^[a-z0-9]$/.test(lower) ? lower : "-";
  })
    .join("")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "repo";

const repoId = (repoPath: string): string => {
  const absolute = path.isAbsolute(repoPath) ? repoPath : path.resolve(repoPath);
  const slug = sanitizeRepoSlug(path.basename(absolute));
  const hash = createHash("sha256").update(absolute).digest("hex").slice(0, 8);
  return `${slug}-${hash}`;
};
