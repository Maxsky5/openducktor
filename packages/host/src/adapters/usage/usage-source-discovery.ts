import { type Dirent, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { RuntimeKind } from "@openducktor/contracts";
import { pathStartsWith } from "@openducktor/path-support";
import { isPathNotFoundError } from "../../effect/host-errors";
import type { UsageLocations, UsageSourceLocation } from "./usage-locations";
import type { UsageSourceFingerprint, UsageSourceFormat } from "./usage-worker-protocol";

export type DiskSource = {
  runtime: RuntimeKind;
  usageSourceId: string;
  path: string;
  format: UsageSourceFormat;
  fingerprint: UsageSourceFingerprint;
};

export type Discovery = {
  sources: DiskSource[];
  withoutHistory: RuntimeKind[];
  withoutHistorySources: string[];
  /** Runtimes with a folder or file that the host could not read. */
  unreadableRuntimes: RuntimeKind[];
  /** Sources with a folder or file that the host could not read. */
  unreadableSources: { id: string; runtime: RuntimeKind }[];
  /** Folders and files that the host could not read. Their stored sources stay. */
  unreadablePaths: string[];
};

/** Parse work in bytes. A compressed rollout holds about 10 times its size. */
export const usageSourceWork = ({
  format,
  fingerprint,
}: Pick<DiskSource, "format" | "fingerprint">): number =>
  format === "jsonl_zst" ? fingerprint.size * 10 : fingerprint.size;

/** Lists a folder for a walk. A folder that cannot be read has no entries in it. */
type ListFolder = (directory: string) => Dirent[];

/** Lists a folder. A missing folder has no entries; other failures throw. */
const entriesOf = (directory: string): Dirent[] => {
  try {
    return readdirSync(directory, { withFileTypes: true });
  } catch (cause) {
    if (isPathNotFoundError(cause)) return [];
    throw cause;
  }
};

/** The size and time of a file, or null when it does not exist. */
const statOf = (file: string) => {
  try {
    return statSync(file);
  } catch (cause) {
    if (isPathNotFoundError(cause)) return null;
    throw cause;
  }
};

const statSource = (
  runtime: RuntimeKind,
  usageSourceId: string,
  file: string,
  format: UsageSourceFormat,
): DiskSource | null => {
  // The runtime removed the file during the walk.
  const stats = statOf(file);
  if (stats === null) return null;
  // A database writes to its write-ahead log first, so the log is part of its fingerprint.
  const log = format === "opencode" || format === "antigravity" ? statOf(`${file}-wal`) : null;
  return {
    runtime,
    usageSourceId,
    path: file,
    format,
    fingerprint: {
      size: stats.size + (log?.size ?? 0),
      modifiedAtMs: Math.max(stats.mtimeMs, log?.mtimeMs ?? 0),
      fileId: `${stats.dev}:${stats.ino}`,
    },
  };
};

/** `projects/<project>/<session>.jsonl` and `projects/<project>/<session>/subagents/*.jsonl`. */
const claudeFiles = (projects: string, entriesOf: ListFolder): string[] => {
  const files: string[] = [];
  for (const project of entriesOf(projects)) {
    if (!project.isDirectory()) continue;
    const projectPath = path.join(projects, project.name);
    for (const entry of entriesOf(projectPath)) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        files.push(path.join(projectPath, entry.name));
      } else if (entry.isDirectory()) {
        const subagents = path.join(projectPath, entry.name, "subagents");
        for (const agent of entriesOf(subagents)) {
          if (agent.isFile() && agent.name.endsWith(".jsonl"))
            files.push(path.join(subagents, agent.name));
        }
      }
    }
  }
  return files;
};

const CODEX_ROLLOUT = /^rollout-.*\.jsonl(\.zst)?$/;

const codexFiles = (directory: string, entriesOf: ListFolder): string[] => {
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const entry of entriesOf(folder)) {
      const entryPath = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(entryPath);
      else if (entry.isFile() && CODEX_ROLLOUT.test(entry.name)) files.push(entryPath);
    }
  };
  walk(directory);
  const plain = new Set(files.filter((file) => file.endsWith(".jsonl")));
  // Codex reads the plain rollout when both forms exist.
  return files.filter((file) => !file.endsWith(".zst") || !plain.has(file.slice(0, -4)));
};

const openCodeFiles = (location: UsageLocations["opencode"], entriesOf: ListFolder): string[] => {
  if (location.databaseFile !== null) return [location.databaseFile];
  return entriesOf(location.directory)
    .filter((entry) => entry.isFile() && /^opencode.*\.db$/.test(entry.name))
    .map((entry) => path.join(location.directory, entry.name));
};

/** `conversations/<cascade>.db`: one database for each conversation and sub-agent. */
const antigravityFiles = (directory: string, entriesOf: ListFolder): string[] =>
  entriesOf(directory)
    .filter((entry) => entry.isFile() && entry.name.endsWith(".db"))
    .map((entry) => path.join(directory, entry.name));

/**
 * Lists the native history sources of each selected usage source. A folder or file that cannot be
 * read gives an `unreadable` issue for its source and runtime, and readable sources stay.
 */
export const discoverUsageSources = (usageSources: readonly UsageSourceLocation[]): Discovery => {
  const discovery: Discovery = {
    sources: [],
    withoutHistory: [],
    withoutHistorySources: [],
    unreadableRuntimes: [],
    unreadableSources: [],
    unreadablePaths: [],
  };
  const runtimeFound = new Map<RuntimeKind, number>();
  const runtimeUnreadable = new Set<RuntimeKind>();
  const runtimeChecked = new Set<RuntimeKind>();

  const collectSource = (
    location: UsageSourceLocation,
    list: (entriesOf: ListFolder) => { file: string; format: UsageSourceFormat }[],
  ) => {
    const runtime = location.runtimeKind;
    runtimeChecked.add(runtime);
    const unreadable: string[] = [];
    const entries: ListFolder = (directory) => {
      try {
        return entriesOf(directory);
      } catch {
        unreadable.push(directory);
        return [];
      }
    };
    let found = 0;
    for (const { file, format } of list(entries)) {
      let source: DiskSource | null;
      try {
        source = statSource(runtime, location.id, file, format);
      } catch {
        unreadable.push(file);
        continue;
      }
      if (source === null) continue;
      discovery.sources.push(source);
      found++;
    }
    runtimeFound.set(runtime, (runtimeFound.get(runtime) ?? 0) + found);
    if (unreadable.length > 0) {
      runtimeUnreadable.add(runtime);
      discovery.unreadableSources.push({ id: location.id, runtime });
      discovery.unreadablePaths.push(...unreadable);
    } else if (found === 0) {
      discovery.withoutHistorySources.push(location.id);
    }
  };

  for (const location of usageSources) {
    switch (location.runtimeKind) {
      case "claude":
        collectSource(location, (entries) =>
          claudeFiles(location.projectsDirectory, entries).map((file) => ({
            file,
            format: "jsonl" as const,
          })),
        );
        break;
      case "codex":
        collectSource(location, (entries) =>
          location.sessionDirectories
            .flatMap((directory) => codexFiles(directory, entries))
            .map((file) => ({
              file,
              format: file.endsWith(".zst") ? ("jsonl_zst" as const) : ("jsonl" as const),
            })),
        );
        break;
      case "opencode":
        collectSource(location, (entries) =>
          openCodeFiles(location, entries).map((file) => ({
            file,
            format: "opencode" as const,
          })),
        );
        break;
      case "antigravity":
        collectSource(location, (entries) =>
          antigravityFiles(location.conversationsDirectory, entries).map((file) => ({
            file,
            format: "antigravity" as const,
          })),
        );
        break;
    }
  }

  for (const runtime of runtimeChecked) {
    if (runtimeUnreadable.has(runtime)) {
      discovery.unreadableRuntimes.push(runtime);
    } else if ((runtimeFound.get(runtime) ?? 0) === 0) {
      discovery.withoutHistory.push(runtime);
    }
  }
  return discovery;
};

/** True for a path inside, or equal to, one of the folders or files. */
export const isInsideAny = (file: string, folders: readonly string[]): boolean =>
  folders.some((folder) => pathStartsWith(file, folder));
