import type {
  AgentSessionUserMessagePart,
  AgentTranscriptModelSelection,
  RuntimeKind,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";

export type TransferScope = {
  workspaceIds: ReadonlySet<string>;
  taskId?: string | undefined;
  sessionId?: string | undefined;
  externalSessionId?: string | undefined;
  workingDirectory?: string | undefined;
};

type Directories = {
  workingDirectory?: string | undefined;
  sourceWorkingDirectory?: string | undefined;
  targetWorkingDirectory?: string | undefined;
};
type LaunchSession = Directories & {
  runtimeKind: RuntimeKind;
  runtimeProfileId?: string | undefined;
  externalSessionId?: string | undefined;
  parentExternalSessionId?: string | undefined;
};

// The router supplies references into a validated copy. Apply it only after a successful move.
export type HeldLaunch = {
  runner?: { runnerId: string };
  session?: LaunchSession | undefined;
  related?: LaunchSession[];
  directory?: Directories | undefined;
  model?: AgentTranscriptModelSelection | null | undefined;
  parts?: AgentSessionUserMessagePart[] | undefined;
  apply?: () => void;
};

export type TransferWrite = {
  kind: "write";
  scope: TransferScope & { runnerIds: ReadonlySet<string> };
  path: string | null;
  chat?: { workspaceId: string; sessionId: string; runnerId: string } | undefined;
};

export type TransferIntent =
  | TransferWrite
  | { kind: "block"; scope: TransferScope }
  | {
      kind: "message" | "launch";
      scope: TransferScope;
      label: string;
      workflow?: boolean;
      read: Effect.Effect<HeldLaunch, HostError>;
    };
