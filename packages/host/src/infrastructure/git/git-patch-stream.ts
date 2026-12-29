import { createHash } from "node:crypto";
import { GIT_INLINE_DIFF_LIMITS, type GitFileDiff } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { GitCommandRunner } from "./git-command-runner";
import { parseDiffGitNewPath } from "./git-diff-header";
import { headerLinePath } from "./git-quoted-path";
import { streamGit } from "./git-stream";

// Chrome blocked for 125 ms at 5,000 lines in the normal viewer and 27 ms at 20,000
// in the virtual viewer. The byte caps bound memory even for a single 5 MiB line (26 ms).
const { bytes: INLINE_BYTES, lines: INLINE_LINES } = GIT_INLINE_DIFF_LIMITS;
const DISPLAY_BYTES = 1024 * 1024;
const DISPLAY_LINES = 20_000;

/** Keep typical branches inline. Separate group budgets make admission independent of read order. */
export const patchBudget = () => ({ remaining: 8 * 1024 * 1024 });
export type PatchBudget = ReturnType<typeof patchBudget>;

export const patchHash = (text: string) => createHash("sha256").update(text).digest("hex");

/** Git writes raw bytes. Only the displayed text loses CR before LF and gets a final blank line. */
export const createPatchReader = (display = false) => {
  const hash = createHash("sha256");
  const parts: Buffer[] = [];
  let bytes = 0;
  let available = display ? DISPLAY_BYTES : INLINE_BYTES;
  let lines = display ? DISPLAY_LINES : INLINE_LINES;
  const write = (chunk: Buffer) => {
    hash.update(chunk);
    bytes += chunk.length;
    if (available === 0 || lines === 0) return;
    let end = Math.min(available, chunk.length);
    let offset = 0;
    while (offset < end) {
      const newline = chunk.indexOf(10, offset);
      if (newline < 0 || newline >= end) break;
      offset = newline + 1;
      if (--lines === 0) {
        end = offset;
        break;
      }
    }
    parts.push(chunk.subarray(0, end));
    available -= end;
  };
  const finish = () => {
    const prefix = Buffer.concat(parts);
    const complete = bytes === prefix.length;
    const end = complete ? prefix.length : prefix.lastIndexOf(10) + 1;
    const text = prefix.toString("utf8", 0, end).replaceAll("\r\n", "\n");
    return { text, bytes, hash: hash.digest("hex"), complete };
  };
  return { write, finish };
};

export type Patch = ReturnType<ReturnType<typeof createPatchReader>["finish"]>;

export const listPatch = (
  patch: Patch,
  budget: PatchBudget,
  source: { originalPath?: string; untracked?: boolean } = {},
) => {
  if (patch.complete && patch.bytes <= budget.remaining) {
    budget.remaining -= patch.bytes;
    return { diff: patch.text + "\n" };
  }
  return { diff: "", deferredPatch: { hash: patch.hash, bytes: patch.bytes, ...source } };
};

/** The final hunk of a preview must describe the lines that are actually present. */
export const displayPatch = (patch: Patch) => {
  const { text, hash, complete } = patch;
  if (complete) return { diff: text + "\n", hash, truncated: false };
  const start = text.lastIndexOf("\n@@ -");
  let diff = "";
  if (start >= 0) {
    const headerEnd = text.indexOf("\n", start + 1);
    const header = text.slice(start + 1, headerEnd);
    const body = text.slice(headerEnd + 1);
    const oldCount = body.match(/^[ -]/gm)?.length ?? 0;
    const newCount = body.match(/^[ +]/gm)?.length ?? 0;
    const prefix = text.slice(0, start + 1);
    if (oldCount + newCount > 0) {
      const adjusted = header.replace(
        /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/,
        `@@ -$1,${oldCount} +$2,${newCount} @@`,
      );
      diff = prefix + adjusted + "\n" + body;
    } else if (prefix.includes("\n@@ -")) diff = prefix;
  }
  return { diff, hash, truncated: true };
};

const SUBMODULE_MODE_LINE =
  /^(?:index \S+|new file mode|deleted file mode|old mode|new mode) 160000$/mu;
const DIRTY_SUBMODULE_DIFF =
  /^diff --git [^\n]*\n--- [^\n]*\n\+\+\+ [^\n]*\n@@ -1 \+1 @@\n-Subproject commit ([0-9a-f]+)\n\+Subproject commit \1-dirty\n*$/u;

const section = (
  patch: Patch,
  budget: PatchBudget,
  include?: (file: string) => boolean,
): GitFileDiff | undefined => {
  const { text } = patch;
  const first = text.slice(0, text.indexOf("\n"));
  const destination = /^(?:rename|copy) to (.*)$/mu.exec(text)?.[1];
  const source = /^(?:rename|copy) from (.*)$/mu.exec(text)?.[1];
  const file = destination ? headerLinePath(destination) : parseDiffGitNewPath(first);
  if (!file || (include && !include(file))) return;
  let type: GitFileDiff["type"] = "modified";
  if (SUBMODULE_MODE_LINE.test(text) || DIRTY_SUBMODULE_DIFF.test(text)) type = "submodule";
  else if (/^(?:new file mode|copy from) /mu.test(text)) type = "added";
  else if (/^deleted file mode /mu.test(text)) type = "deleted";
  else if (/^rename from /mu.test(text)) type = "renamed";
  // Whole-group stage checks also need to know about edits inside submodules.
  const content = listPatch(patch, budget, source ? { originalPath: headerLinePath(source) } : {});
  if (type === "submodule" && DIRTY_SUBMODULE_DIFF.test(text) && content.deferredPatch)
    return { file, type, additions: 0, deletions: 0, diff: text + "\n" };
  return { file, type, additions: 0, deletions: 0, ...content };
};

const SEPARATOR = Buffer.from("\ndiff --git ");
/** Keep only the possible separator across reads, even if a single line spans many buffers. */
export const createDiffReader = (budget: PatchBudget, include?: (file: string) => boolean) => {
  let reader = createPatchReader();
  let tail = Buffer.alloc(0);
  const files: GitFileDiff[] = [];
  const flush = () => {
    const patch = reader.finish();
    if (patch.text.startsWith("diff --git ")) {
      const entry = section(patch, budget, include);
      if (entry) files.push(entry);
    }
  };
  const write = (chunk: Buffer) => {
    const data = tail.length ? Buffer.concat([tail, chunk]) : chunk;
    let start = 0;
    for (let split = data.indexOf(SEPARATOR); split >= 0; split = data.indexOf(SEPARATOR, start)) {
      reader.write(data.subarray(start, split + 1));
      flush();
      reader = createPatchReader();
      start = split + 1;
    }
    const end = Math.max(start, data.length - SEPARATOR.length + 1);
    reader.write(data.subarray(start, end));
    tail = Buffer.from(data.subarray(end));
  };
  return {
    write,
    finish: () => {
      reader.write(tail);
      flush();
      return files;
    },
  };
};

export const readDiffSections = (
  runner: GitCommandRunner,
  directory: string,
  args: string[],
  budget: PatchBudget,
  include?: (file: string) => boolean,
) =>
  Effect.gen(function* () {
    const reader = createDiffReader(budget, include);
    const result = yield* streamGit(runner, directory, args, reader.write);
    if (!result.ok)
      return yield* Effect.fail(
        new HostOperationError({
          operation: "git.diff",
          message: `git ${args.join(" ")} failed: ${result.stderr.trim()}`,
        }),
      );
    return reader.finish();
  });
