import type { TransferGit, TransferFile } from "@openducktor/contracts/runner-link";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

type Operation<A> = Effect.Effect<A, HostError>;

export type TransferGitPort = {
  checkContent(repo: string, state: TransferGit): Operation<void>;
  inspect(
    dir: string,
    name?: string | null,
  ): Operation<Pick<TransferGit, "head" | "attached" | "branch">>;
  requireCheckout(dir: string, repo: string): Operation<void>;
  worktreeAbsent(repo: string, dir: string): Operation<boolean>;
  requireAbsent(dir: string): Operation<void>;
  fingerprint(dir: string, moveId: string, name?: string): Operation<string>;
  gitDir(dir: string): Operation<string>;
  upstream(dir: string, name: string): Operation<{ branch: string; remote?: string } | null>;
  checkBranchName(dir: string, name: string): Operation<string>;
  assertAncestor(dir: string, older: string, tip: string): Operation<void>;
  tips(dir: string): Operation<string[]>;
  branches(
    repo: string,
  ): Operation<
    { tip: string; name: string; treeOid: string; worktreePath: string | null; occupied: boolean }[]
  >;
  capture(dir: string, moveId: string, name?: string | null): Operation<TransferGit>;
  verify(dir: string, moveId: string, expected: TransferGit): Operation<void>;
  restoreBranch(repo: string, name: string, tip: string, previous: string): Operation<void>;
  branch(repo: string, name: string, tip: string | null, previous: string | null): Operation<void>;
  create(repo: string, dir: string, head: string, branch: string | null): Operation<string>;
  restore(dir: string, state: TransferGit): Operation<void>;
  remove(repo: string, dir: string, gitDir: string): Operation<void>;
  clear(repo: string, moveId: string): Operation<void>;
};

export type TransferFilesPort = {
  resolve(key: TransferFile): string;
  read(key: TransferFile): Operation<Uint8Array | null>;
  write(key: TransferFile, bytes: Uint8Array): Operation<void>;
  remove(key: TransferFile, localName: string, digest: string): Operation<void>;
};
