import type {
  CommitsAheadBehind,
  GitFileDiff,
  FileStatus,
  GitCurrentBranch,
  GitDiffScope,
  GitResetSnapshot,
  GitUpstreamAheadBehind,
  GitWorktreeStatusSnapshot,
} from "@openducktor/contracts";
import { HostValidationError } from "../../effect/host-errors";
import type { GitLocalChangeGroupData } from "../../ports/git-port";

const gitWorktreeHashVersion = 1;
/** Local group snapshots hash full object IDs and the checkout revision. */
const gitLocalChangesHashVersion = 2;

const utf8Encoder = new TextEncoder();
const stringScratchBuffer = new Uint8Array(4096);

class WorktreeSnapshotHasher {
  private high = 0xcbf29ce4 | 0;
  private low = 0x84222325 | 0;

  updateByte(value: number): void {
    let high = this.high;
    let low = this.low ^ (value & 0xff);
    // FNV prime = 2^40 + 435. Split the low product into 16-bit limbs for its carry.
    const lowProduct = (low & 0xffff) * 435;
    const middle = (low >>> 16) * 435 + (lowProduct >>> 16);
    high = (Math.imul(high, 435) + (low << 8) + (middle >>> 16)) | 0;
    low = Math.imul(low, 435);
    this.high = high;
    this.low = low;
  }

  updateBytes(values: Uint8Array, length = values.length): void {
    let high = this.high;
    let low = this.low;
    for (let index = 0; index < length; index += 1) {
      low ^= values[index]!;
      // FNV prime = 2^40 + 435. Split the low product into 16-bit limbs for its carry.
      const lowProduct = (low & 0xffff) * 435;
      const middle = (low >>> 16) * 435 + (lowProduct >>> 16);
      high = (Math.imul(high, 435) + (low << 8) + (middle >>> 16)) | 0;
      low = Math.imul(low, 435);
    }
    this.high = high;
    this.low = low;
  }

  updateBool(value: boolean): void {
    this.updateByte(value ? 1 : 0);
  }

  updateU32(value: number): void {
    const unsigned = value >>> 0;
    this.updateByte(unsigned & 0xff);
    this.updateByte((unsigned >>> 8) & 0xff);
    this.updateByte((unsigned >>> 16) & 0xff);
    this.updateByte((unsigned >>> 24) & 0xff);
  }

  updateU64(value: number): void {
    const low = value >>> 0;
    const high = Math.floor(value / 0x100000000) >>> 0;
    this.updateU32(low);
    this.updateU32(high);
  }

  updateString(value: string): void {
    if (value.length <= 1024) {
      const { read, written } = utf8Encoder.encodeInto(value, stringScratchBuffer);
      if (read === value.length) {
        this.updateU64(written);
        this.updateBytes(stringScratchBuffer, written);
        return;
      }
    }
    const bytes = utf8Encoder.encode(value);
    this.updateU64(bytes.length);
    this.updateBytes(bytes);
  }

  finishHex(): string {
    return (
      (this.high >>> 0).toString(16).padStart(8, "0") +
      (this.low >>> 0).toString(16).padStart(8, "0")
    );
  }
}

const hashOptionalString = (hasher: WorktreeSnapshotHasher, value: string | undefined): void => {
  if (value === undefined) {
    hasher.updateByte(0);
    return;
  }

  hasher.updateByte(1);
  hasher.updateString(value);
};

const hashUpstreamAheadBehind = (
  hasher: WorktreeSnapshotHasher,
  upstreamAheadBehind: GitUpstreamAheadBehind,
): void => {
  if (upstreamAheadBehind.outcome === "tracking") {
    hasher.updateString("tracking");
    hasher.updateU32(upstreamAheadBehind.ahead);
    hasher.updateU32(upstreamAheadBehind.behind);
    return;
  }

  if (upstreamAheadBehind.outcome === "untracked") {
    hasher.updateString("untracked");
    hasher.updateU32(upstreamAheadBehind.ahead);
    return;
  }

  hasher.updateString("error");
  hasher.updateString(upstreamAheadBehind.message);
};

export const hashWorktreeStatusPayload = (
  currentBranch: GitCurrentBranch,
  fileStatuses: FileStatus[],
  targetAheadBehind: CommitsAheadBehind,
  upstreamAheadBehind: GitUpstreamAheadBehind,
): string => {
  const hasher = new WorktreeSnapshotHasher();

  hashOptionalString(hasher, currentBranch.name);
  hasher.updateBool(currentBranch.detached);
  hasher.updateU64(fileStatuses.length);
  for (const status of fileStatuses) {
    hasher.updateString(status.path);
    hasher.updateString(status.status);
    hasher.updateBool(status.staged);
  }

  hasher.updateU32(targetAheadBehind.ahead);
  hasher.updateU32(targetAheadBehind.behind);
  hashUpstreamAheadBehind(hasher, upstreamAheadBehind);

  return hasher.finishHex();
};

export const hashWorktreeDiffPayload = (fileDiffs: GitFileDiff[]): string => {
  const hasher = new WorktreeSnapshotHasher();
  hasher.updateU64(fileDiffs.length);

  for (const diff of fileDiffs) {
    hasher.updateString(diff.file);
    hasher.updateString(diff.type);
    hasher.updateU32(diff.additions);
    hasher.updateU32(diff.deletions);
    hasher.updateString(diff.deferredPatch?.hash ?? diff.diff);
  }

  return hasher.finishHex();
};

export const createWorktreeSnapshot = (
  effectiveWorkingDir: string,
  targetBranch: string,
  diffScope: GitDiffScope,
  statusHash: string,
  diffHash: string,
  observedAtMs: number,
): GitWorktreeStatusSnapshot => ({
  effectiveWorkingDir,
  targetBranch,
  diffScope,
  observedAtMs,
  hashVersion: gitWorktreeHashVersion,
  statusHash,
  diffHash,
});

/** A snapshot of one local group. Diffs with full object IDs cover binary and untracked content. */
export const hashLocalGroupSnapshot = (
  currentBranch: GitCurrentBranch,
  group: GitLocalChangeGroupData,
): GitResetSnapshot => {
  const hasher = new WorktreeSnapshotHasher();
  hashOptionalString(hasher, currentBranch.name);
  hasher.updateBool(currentBranch.detached);
  hashOptionalString(hasher, currentBranch.revision);
  hasher.updateU64(group.fileStatuses.length);
  for (const status of group.fileStatuses) {
    hasher.updateString(status.path);
    hashOptionalString(hasher, status.originalPath);
    hasher.updateString(status.status);
  }
  return {
    hashVersion: gitLocalChangesHashVersion,
    statusHash: hasher.finishHex(),
    diffHash: hashWorktreeDiffPayload(group.fileDiffs),
  };
};

const snapshotsEqual = (left: GitResetSnapshot, right: GitResetSnapshot): boolean =>
  left.hashVersion === right.hashVersion &&
  left.statusHash === right.statusHash &&
  left.diffHash === right.diffHash;

/** Rejects a write that the user reviewed in other content than Git has now. */
export const validateLocalSnapshotsMatch = (
  expected: readonly GitResetSnapshot[],
  actual: readonly GitResetSnapshot[],
): void => {
  if (expected.some((snapshot, index) => !snapshotsEqual(snapshot, actual[index] ?? snapshot))) {
    throw new HostValidationError({
      field: "snapshots",
      message: "The displayed changes are out of date. Refresh and review them.",
    });
  }
};
