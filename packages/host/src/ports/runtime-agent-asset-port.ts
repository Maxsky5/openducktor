import type {
  AgentAssetDefinition,
  AgentAssetDraft,
  AgentAssetIssue,
  AgentAssetKind,
  AgentAssetLevel,
  AgentAssetMcpSignInResult,
  AgentAssetModelChoice,
  AgentAssetNativeFields,
  AgentAssetNativeFormat,
  AgentAssetNativeText,
  AgentAssetOptions,
  AgentAssetSkillInvocation,
  AgentAssetSource,
  RuntimeKind,
  RuntimeMcpConnection,
  SessionMcpServerOption,
} from "@openducktor/contracts";
import type { AgentSessionMcpDefinition } from "@openducktor/core";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

/** The folders of one asset read. `repoRoot` is the main checkout, never a task worktree. */
export type AgentAssetRoots = {
  readonly homeDir: string;
  readonly repoRoot: string | null;
  /** Optional session working directory (for example a Git worktree) for session-scoped reads. */
  readonly sessionDirectory?: string | null;
};

export type SessionMcpServerEntry = {
  readonly option: SessionMcpServerOption;
  readonly definition: AgentSessionMcpDefinition | null;
};

export type SessionMcpRuntimeOptions = {
  readonly servers: ReadonlyArray<SessionMcpServerEntry>;
  readonly note: string | null;
};

export type AgentAssetSecretValue = { readonly key: string; readonly value: string };

export type AgentAssetRecordContent =
  | {
      readonly kind: "skill";
      readonly instructions: string;
      readonly invocation: AgentAssetSkillInvocation;
      readonly native: AgentAssetNativeText;
    }
  | {
      readonly kind: "subagent";
      readonly instructions: string;
      readonly model: AgentAssetModelChoice;
      readonly native: AgentAssetNativeText;
    }
  | {
      readonly kind: "mcp_server";
      readonly transport: "stdio" | "remote";
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: ReadonlyArray<AgentAssetSecretValue>;
      readonly url: string;
      readonly headers: ReadonlyArray<AgentAssetSecretValue>;
      readonly native: AgentAssetNativeText;
    };

export type ResolvedAgentAssetDraft =
  | Extract<AgentAssetDraft, { kind: "skill" | "subagent" }>
  | (Omit<Extract<AgentAssetDraft, { kind: "mcp_server" }>, "env" | "headers"> & {
      readonly env: ReadonlyArray<AgentAssetSecretValue>;
      readonly headers: ReadonlyArray<AgentAssetSecretValue>;
    });

export type AgentAssetStoreEntry = {
  readonly key: string;
  readonly name: string;
  readonly description: string | null;
  readonly path: string;
  readonly revision: string;
  readonly content: AgentAssetRecordContent;
  readonly disabledInEntry: boolean;
  /** Why the runtime does not load the entry, or `null` when it loads it. */
  readonly invalidReason: string | null;
  /** Raw native table object from the config file, host-internal only. */
  readonly rawEntry?: AgentSessionMcpDefinition;
};

type AgentAssetStoreWrite = {
  readonly previous: AgentAssetStoreEntry | null;
  readonly draft: ResolvedAgentAssetDraft;
  readonly nativeText: string;
  /** The runtime options of the copy. A known option that is absent is removed. */
  readonly options: AgentAssetOptions;
  readonly model: AgentAssetModelChoice | null;
  /** The file of the copy that a new skill comes from. The new skill gets the other files of its folder. */
  readonly sourceFile?: string | null;
};

export type AgentAssetStore = {
  /** Stable identity of the location. Equal for every runtime that reads it. */
  readonly id: string;
  readonly kind: AgentAssetKind;
  readonly level: AgentAssetLevel;
  readonly source: Extract<AgentAssetSource, "user" | "repository" | "local">;
  readonly path: string;
  readonly readers: ReadonlyArray<RuntimeKind>;
  /** The repository that every write of the store must stay in, or `null` at user level. */
  readonly root: string | null;
  readonly nativeFormat: AgentAssetNativeFormat;
  list(): Effect.Effect<ReadonlyArray<AgentAssetStoreEntry>, HostError>;
  /**
   * The file that a write of `name` changes. `previous: null` gives the file of a new entry. An
   * entry keeps its file unless the write renames it.
   */
  targetPath(previous: AgentAssetStoreEntry | null, name: string): string;
  validate(
    draft: ResolvedAgentAssetDraft,
    nativeText: string,
    model: AgentAssetModelChoice | null,
    options: AgentAssetOptions,
  ): ReadonlyArray<AgentAssetIssue>;
  /**
   * Writes one entry. `previous: null` creates it. A changed file fails the write. A failed write
   * leaves the entry as it was.
   */
  write(
    input: AgentAssetStoreWrite,
  ): Effect.Effect<{ readonly path: string; readonly key: string }, HostError>;
  remove(entry: AgentAssetStoreEntry): Effect.Effect<void, HostError>;
  /**
   * Turns the entry on or off with a field of the entry itself, such as `enabled = false`. Absent
   * when the entry has no such field.
   */
  setEnabled?(entry: AgentAssetStoreEntry, enabled: boolean): Effect.Effect<void, HostError>;
};

type AgentAssetRecordFields = Omit<AgentAssetDefinition, "content" | "gitTracked">;

/** A definition that the runtime reads from a file that OpenDucktor can change. */
export type AgentAssetFileRecord = AgentAssetRecordFields & {
  readonly origin: "file";
  readonly content: AgentAssetRecordContent;
  readonly store: AgentAssetStore;
  readonly entry: AgentAssetStoreEntry;
};

/** A definition that only the runtime API reports. It is read-only. */
type AgentAssetApiRecord = AgentAssetRecordFields & {
  readonly origin: "api";
  readonly content: null;
  /** The place of the definition in the load order of the runtime. A later place wins. */
  readonly loadOrder: number | null;
};

export type AgentAssetRecord = AgentAssetFileRecord | AgentAssetApiRecord;

export type AgentAssetMcpSignInStart = {
  readonly authorizationUrl: string;
  readonly completion: Effect.Effect<AgentAssetMcpSignInResult>;
};

export type RuntimeAgentAssetPort = {
  readonly runtimeKind: RuntimeKind;
  /** `filesOnly` skips the definitions that only the runtime API reports. */
  list(
    roots: AgentAssetRoots,
    options?: { readonly filesOnly?: boolean },
  ): Effect.Effect<ReadonlyArray<AgentAssetRecord>, HostError>;
  /** Every store of this runtime, in the order of preference for a new definition. */
  stores(roots: AgentAssetRoots): Effect.Effect<ReadonlyArray<AgentAssetStore>, HostError>;
  assetsChanged(kind: AgentAssetKind): void;
  validateName(kind: AgentAssetKind, name: string): string | null;
  /** The native fields of each kind that this runtime reads, for the editor. */
  readonly nativeFields: AgentAssetNativeFields;
  setEnabled(
    roots: AgentAssetRoots,
    record: AgentAssetRecord,
    enabled: boolean,
  ): Effect.Effect<void, HostError>;
  /**
   * Runs the write that renames a copy to `name`, and moves the off state of the copy to the new
   * name when the runtime keeps it outside the file.
   */
  keepOffState<A>(
    roots: AgentAssetRoots,
    record: AgentAssetRecord,
    name: string,
    write: Effect.Effect<A, HostError>,
  ): Effect.Effect<A, HostError>;
  mcpConnections(
    roots: AgentAssetRoots,
  ): Effect.Effect<ReadonlyArray<RuntimeMcpConnection>, HostError>;
  sessionMcpServers(input: {
    readonly roots: AgentAssetRoots;
    readonly sessionDirectory: string;
    readonly catalog: boolean;
  }): Effect.Effect<SessionMcpRuntimeOptions, HostError>;
  startMcpSignIn(
    roots: AgentAssetRoots,
    serverName: string,
  ): Effect.Effect<AgentAssetMcpSignInStart, HostError>;
};
